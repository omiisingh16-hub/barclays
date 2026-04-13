/**
 * ╔══════════════════════════════════════════════════════════╗
 * ║        TELEGRAM USERBOT FORWARDER — SINGLE FILE          ║
 * ║  Forward messages from ANY group (member only, no admin) ║
 * ╚══════════════════════════════════════════════════════════╝
 *
 * SETUP:
 *   1. npm install telegram express readline-sync dotenv
 *   2. Fill the CONFIG section below OR create a .env file
 *   3. Run:  node bot.js --login   (first time only — saves session)
 *   4. Run:  node bot.js           (starts the forwarder + web dashboard)
 *
 * REQUIREMENTS:
 *   - Get API_ID & API_HASH from https://my.telegram.org
 *   - Your account must be a MEMBER of the source group
 *   - Bot does NOT need to be admin anywhere
 */

"use strict";

// ─── DEPENDENCIES ────────────────────────────────────────────────────────────
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { NewMessage } = require("telegram/events");
const readline = require("readline");
const http = require("http");
const fs = require("fs");
const path = require("path");

// ─── CONFIG (edit these OR use a .env file) ───────────────────────────────────
// Load .env if present
if (fs.existsSync(".env")) {
  fs.readFileSync(".env", "utf8")
    .split("\n")
    .forEach((line) => {
      const [k, ...v] = line.split("=");
      if (k && v.length) process.env[k.trim()] = v.join("=").trim();
    });
}

const CONFIG = {
  API_ID: Number(process.env.API_ID || "0"),           // from my.telegram.org
  API_HASH: process.env.API_HASH || "",                 // from my.telegram.org
  SESSION_FILE: process.env.SESSION_FILE || ".session", // saved session path
  SOURCE_CHAT: process.env.SOURCE_CHAT || "",           // username or chat ID e.g. @durov or -1001234567890
  DEST_CHAT: process.env.DEST_CHAT || "",               // your group ID or username
  KEYWORDS: process.env.KEYWORDS || "",                 // comma-separated, empty = forward all
  FORWARD_MEDIA: process.env.FORWARD_MEDIA !== "false", // true by default
  DASHBOARD_PORT: Number(process.env.PORT || 3000),
};

// ─── STATE ────────────────────────────────────────────────────────────────────
const state = {
  isRunning: false,
  isActive: CONFIG.SOURCE_CHAT && CONFIG.DEST_CHAT,
  logs: [],
  stats: { forwarded: 0, failed: 0, skipped: 0 },
  config: {
    sourceChat: CONFIG.SOURCE_CHAT,
    destChat: CONFIG.DEST_CHAT,
    keywords: CONFIG.KEYWORDS,
    forwardMedia: CONFIG.FORWARD_MEDIA,
    isActive: !!(CONFIG.SOURCE_CHAT && CONFIG.DEST_CHAT),
  },
  botUsername: "",
};

let client = null;

// ─── LOGGER ───────────────────────────────────────────────────────────────────
function addLog(from, text, status, reason = "") {
  const entry = {
    id: Math.random().toString(36).slice(2),
    time: new Date().toLocaleTimeString(),
    from,
    text: (text || "").slice(0, 120),
    status,
    reason,
  };
  state.logs.unshift(entry);
  if (state.logs.length > 300) state.logs = state.logs.slice(0, 300);
  state.stats[status]++;
  console.log(`[${status.toUpperCase()}] ${from}: ${entry.text}`);
}

// ─── TELEGRAM LOGIN ───────────────────────────────────────────────────────────
async function login() {
  console.log("\n🔐 Telegram Login\n");

  if (!CONFIG.API_ID || !CONFIG.API_HASH) {
    console.error("❌ Set API_ID and API_HASH in .env or CONFIG section");
    process.exit(1);
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, res));

  const tgClient = new TelegramClient(
    new StringSession(""),
    CONFIG.API_ID,
    CONFIG.API_HASH,
    { connectionRetries: 5 }
  );

  await tgClient.start({
    phoneNumber: () => ask("📱 Phone number (with country code, e.g. +91...): "),
    password: () => ask("🔑 2FA Password (press Enter if none): "),
    phoneCode: () => ask("📨 Code from Telegram: "),
    onError: (err) => console.error("Error:", err),
  });

 const session = process.env.TELEGRAM_SESSION || fs.readFileSync(CONFIG.SESSION_FILE, "utf8").trim();
  console.log(`\n✅ Logged in! Session saved to ${CONFIG.SESSION_FILE}`);
  console.log("Now run:  node bot.js\n");
  rl.close();
  await tgClient.disconnect();
  process.exit(0);
}

// ─── START FORWARDER ──────────────────────────────────────────────────────────
async function startForwarder() {
  if (state.isRunning) return;

  if (!CONFIG.API_ID || !CONFIG.API_HASH) {
    throw new Error("API_ID and API_HASH are required");
  }

  if (!fs.existsSync(CONFIG.SESSION_FILE)) {
    throw new Error("No session found. Run: node bot.js --login");
  }

  const session = fs.readFileSync(CONFIG.SESSION_FILE, "utf8").trim();

  client = new TelegramClient(
    new StringSession(session),
    CONFIG.API_ID,
    CONFIG.API_HASH,
    { connectionRetries: 5, autoReconnect: true }
  );

  await client.connect();

  const me = await client.getMe();
  state.botUsername = me.username || me.firstName || "User";
  console.log(`✅ Connected as @${state.botUsername}`);

  attachHandler();
  state.isRunning = true;
}

function attachHandler() {
  const { sourceChat, destChat, keywords, forwardMedia, isActive } = state.config;

  if (!sourceChat || !destChat) return;

  // Remove old handlers
  client.removeEventHandler(null);

  client.addEventHandler(async (event) => {
    if (!state.config.isActive) return;

    const msg = event.message;
    if (!msg) return;

    const text = msg.text || msg.message || "";
    const chatTitle = event.chat?.title || event.chat?.username || "Unknown";
    const hasMedia = !!(msg.photo || msg.video || msg.document || msg.audio || msg.sticker || msg.voice);

    // Media filter
    if (hasMedia && !state.config.forwardMedia) {
      addLog(chatTitle, "[media]", "skipped", "Media forwarding off");
      return;
    }

    // Keyword filter
    const kws = state.config.keywords
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);

    if (kws.length > 0) {
      const lowerText = text.toLowerCase();
      if (!kws.some((kw) => lowerText.includes(kw))) {
        addLog(chatTitle, text || "[media]", "skipped", "No keyword match");
        return;
      }
    }

    // Forward
try {
  if (msg.media) {
    await client.sendFile(state.config.destChat, {
      file: msg.media,
      caption: msg.message || "",
      forceDocument: false,
    });
  } else if (msg.text) {
    await client.sendMessage(state.config.destChat, {
      message: msg.text,
    });
  }
  addLog(chatTitle, text || "[media]", "forwarded");
} catch (err) {
  addLog(chatTitle, text || "[media]", "failed", err.message);
}
}, new NewMessage({}));

console.log(`📡 Listening: ${sourceChat} → ${destChat}`);
}

// ─── DASHBOARD HTML ───────────────────────────────────────────────────────────
function getDashboardHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>TG Forwarder</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;600;700&display=swap');

  :root {
    --bg: #080b10;
    --surface: #0d1117;
    --border: rgba(56,189,248,0.12);
    --accent: #38bdf8;
    --accent2: #818cf8;
    --green: #34d399;
    --red: #f87171;
    --yellow: #fbbf24;
    --text: #e2e8f0;
    --muted: rgba(226,232,240,0.35);
    --dimmer: rgba(226,232,240,0.12);
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    font-family: 'JetBrains Mono', monospace;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    overflow-x: hidden;
  }

  /* Grid bg */
  body::before {
    content: '';
    position: fixed;
    inset: 0;
    background-image:
      linear-gradient(rgba(56,189,248,0.03) 1px, transparent 1px),
      linear-gradient(90deg, rgba(56,189,248,0.03) 1px, transparent 1px);
    background-size: 32px 32px;
    pointer-events: none;
  }

  /* Glow orbs */
  body::after {
    content: '';
    position: fixed;
    top: -200px; left: -200px;
    width: 600px; height: 600px;
    background: radial-gradient(circle, rgba(56,189,248,0.04) 0%, transparent 70%);
    pointer-events: none;
  }

  header {
    position: sticky; top: 0; z-index: 50;
    border-bottom: 1px solid var(--border);
    background: rgba(8,11,16,0.85);
    backdrop-filter: blur(16px);
    padding: 14px 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .logo { display: flex; align-items: center; gap: 12px; }
  .logo-icon {
    width: 34px; height: 34px;
    border: 1px solid rgba(56,189,248,0.3);
    border-radius: 6px;
    display: flex; align-items: center; justify-content: center;
    background: rgba(56,189,248,0.05);
  }
  .logo-title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.25em;
    color: var(--accent);
    text-transform: uppercase;
  }
  .logo-sub { font-size: 9px; color: var(--dimmer); letter-spacing: 0.15em; margin-top: 1px; }

  .status-pill {
    display: flex; align-items: center; gap: 8px;
    padding: 5px 12px;
    border: 1px solid var(--border);
    border-radius: 20px;
    font-size: 9px;
    letter-spacing: 0.2em;
    color: var(--muted);
    text-transform: uppercase;
  }
  .dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--dimmer);
    transition: all 0.3s;
  }
  .dot.active { background: var(--green); box-shadow: 0 0 8px var(--green); }

  main { max-width: 1100px; margin: 0 auto; padding: 28px; display: grid; grid-template-columns: 320px 1fr; gap: 20px; }

  .card {
    background: rgba(13,17,23,0.8);
    border: 1px solid var(--border);
    border-radius: 10px;
    backdrop-filter: blur(10px);
    overflow: hidden;
  }
  .card-header {
    padding: 14px 18px;
    border-bottom: 1px solid var(--border);
    font-size: 9px;
    letter-spacing: 0.3em;
    color: var(--muted);
    text-transform: uppercase;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  /* Stats */
  .stats { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .stat-card {
    background: rgba(13,17,23,0.8);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 20px 22px;
    position: relative;
    overflow: hidden;
  }
  .stat-card::before {
    content: '';
    position: absolute;
    inset: 0;
    opacity: 0;
    transition: opacity 0.3s;
  }
  .stat-card:hover::before { opacity: 1; }
  .stat-label { font-size: 9px; letter-spacing: 0.25em; color: var(--muted); text-transform: uppercase; margin-bottom: 10px; }
  .stat-value { font-size: 42px; font-weight: 700; line-height: 1; }
  .stat-forwarded .stat-value { color: var(--accent); text-shadow: 0 0 30px rgba(56,189,248,0.4); }
  .stat-failed .stat-value { color: var(--red); text-shadow: 0 0 30px rgba(248,113,113,0.4); }
  .stat-skipped .stat-value { color: var(--yellow); text-shadow: 0 0 30px rgba(251,191,36,0.4); }

  /* Left panel */
  .left-panel { display: flex; flex-direction: column; gap: 16px; }

  .form-group { padding: 18px; display: flex; flex-direction: column; gap: 14px; }
  label { font-size: 9px; letter-spacing: 0.2em; color: var(--muted); text-transform: uppercase; display: block; margin-bottom: 5px; }

  input[type="text"] {
    width: 100%;
    background: rgba(0,0,0,0.4);
    border: 1px solid rgba(56,189,248,0.1);
    border-radius: 6px;
    padding: 9px 12px;
    font-size: 12px;
    font-family: inherit;
    color: var(--text);
    outline: none;
    transition: border-color 0.2s;
  }
  input[type="text"]:focus { border-color: rgba(56,189,248,0.4); }
  input[type="text"]::placeholder { color: var(--dimmer); }
  .hint { font-size: 9px; color: var(--dimmer); margin-top: 3px; }

  .toggle-row { display: flex; align-items: center; justify-content: space-between; }
  .toggle-label { font-size: 10px; letter-spacing: 0.15em; color: var(--muted); text-transform: uppercase; }
  .toggle {
    width: 40px; height: 22px;
    border-radius: 11px;
    border: 1px solid rgba(56,189,248,0.15);
    background: rgba(0,0,0,0.4);
    position: relative; cursor: pointer;
    transition: all 0.25s;
  }
  .toggle.on { background: rgba(56,189,248,0.15); border-color: rgba(56,189,248,0.4); }
  .toggle.on.green { background: rgba(52,211,153,0.15); border-color: rgba(52,211,153,0.4); }
  .toggle-knob {
    position: absolute; top: 3px; left: 3px;
    width: 14px; height: 14px; border-radius: 50%;
    background: var(--dimmer);
    transition: all 0.25s;
  }
  .toggle.on .toggle-knob { transform: translateX(18px); background: var(--accent); }
  .toggle.on.green .toggle-knob { background: var(--green); }

  .btn {
    width: 100%;
    padding: 10px;
    font-family: inherit;
    font-size: 10px;
    letter-spacing: 0.2em;
    text-transform: uppercase;
    border-radius: 6px;
    cursor: pointer;
    transition: all 0.2s;
    font-weight: 600;
  }
  .btn-primary {
    background: rgba(56,189,248,0.08);
    border: 1px solid rgba(56,189,248,0.3);
    color: var(--accent);
  }
  .btn-primary:hover { background: rgba(56,189,248,0.14); }
  .btn-success { border-color: rgba(52,211,153,0.4); color: var(--green); background: rgba(52,211,153,0.07); }
  .btn-error { border-color: rgba(248,113,113,0.4); color: var(--red); background: rgba(248,113,113,0.07); }
  .btn-ghost { background: transparent; border: 1px solid var(--border); color: var(--muted); }
  .btn-ghost:hover { border-color: rgba(56,189,248,0.2); color: var(--accent); }
  .btn-sm { width: auto; padding: 5px 14px; }

  /* Log area */
  .right-panel { display: flex; flex-direction: column; gap: 16px; }
  .log-list {
    max-height: 520px;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: rgba(56,189,248,0.15) transparent;
  }
  .log-item {
    padding: 11px 18px;
    border-bottom: 1px solid rgba(56,189,248,0.04);
    display: flex;
    gap: 14px;
    align-items: flex-start;
    transition: background 0.15s;
  }
  .log-item:hover { background: rgba(56,189,248,0.02); }
  .log-status {
    font-size: 8px; letter-spacing: 0.2em; text-transform: uppercase;
    padding: 2px 7px; border-radius: 3px; white-space: nowrap; margin-top: 1px;
    font-weight: 700;
  }
  .log-status.forwarded { color: var(--accent); background: rgba(56,189,248,0.08); }
  .log-status.failed { color: var(--red); background: rgba(248,113,113,0.08); }
  .log-status.skipped { color: var(--yellow); background: rgba(251,191,36,0.08); }
  .log-from { font-size: 9px; color: var(--dimmer); margin-bottom: 2px; }
  .log-text { font-size: 11px; color: rgba(226,232,240,0.65); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 500px; }
  .empty-log {
    padding: 60px 20px;
    text-align: center;
    font-size: 10px;
    letter-spacing: 0.2em;
    color: var(--dimmer);
    text-transform: uppercase;
  }

  /* Connection panel */
  .conn-body { padding: 18px; display: flex; flex-direction: column; gap: 12px; }
  .conn-status { display: flex; align-items: center; gap: 8px; font-size: 10px; color: var(--muted); }

  /* Instructions */
  .instructions { grid-column: 1 / -1; }
  .steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0; }
  .step {
    padding: 16px 18px;
    border-right: 1px solid var(--border);
    display: flex; gap: 10px;
  }
  .step:last-child { border-right: none; }
  .step-num { font-size: 22px; font-weight: 700; color: rgba(56,189,248,0.2); line-height: 1; flex-shrink: 0; }
  .step-text { font-size: 10px; color: var(--dimmer); line-height: 1.6; }

  @media(max-width:900px) {
    main { grid-template-columns: 1fr; }
    .stats { grid-template-columns: repeat(3,1fr); }
    .steps { grid-template-columns: 1fr 1fr; }
  }
</style>
</head>
<body>

<header>
  <div class="logo">
    <div class="logo-icon">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="#38bdf8">
        <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.248l-2.02 9.52c-.148.658-.537.818-1.084.508l-3-2.21-1.447 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.12l-6.871 4.326-2.962-.924c-.643-.204-.657-.643.136-.953l11.57-4.461c.537-.194 1.006.131.883.701z"/>
      </svg>
    </div>
    <div>
      <div class="logo-title">TG Forwarder</div>
      <div class="logo-sub" id="bot-username">not connected</div>
    </div>
  </div>
  <div class="status-pill">
    <div class="dot" id="status-dot"></div>
    <span id="status-text">Inactive</span>
  </div>
</header>

<main>
  <!-- Stats -->
  <div class="stats">
    <div class="card stat-card stat-forwarded">
      <div class="stat-label">Forwarded</div>
      <div class="stat-value" id="stat-forwarded">0</div>
    </div>
    <div class="card stat-card stat-failed">
      <div class="stat-label">Failed</div>
      <div class="stat-value" id="stat-failed">0</div>
    </div>
    <div class="card stat-card stat-skipped">
      <div class="stat-label">Skipped</div>
      <div class="stat-value" id="stat-skipped">0</div>
    </div>
  </div>

  <!-- Left Panel -->
  <div class="left-panel">

    <!-- Config -->
    <div class="card">
      <div class="card-header">Configuration</div>
      <div class="form-group">
        <div>
          <label>Source Group</label>
          <input type="text" id="sourceChat" placeholder="@groupusername or -1001234..." />
          <div class="hint">Public group username or chat ID</div>
        </div>
        <div>
          <label>Destination Group</label>
          <input type="text" id="destChat" placeholder="@mygroup or -1001234..." />
        </div>
        <div>
          <label>Keywords Filter</label>
          <input type="text" id="keywords" placeholder="crypto, news, alert" />
          <div class="hint">Empty = forward everything</div>
        </div>
        <div class="toggle-row">
          <span class="toggle-label">Forward Media</span>
          <div class="toggle on" id="toggle-media" onclick="toggleMedia()">
            <div class="toggle-knob"></div>
          </div>
        </div>
        <div class="toggle-row">
          <span class="toggle-label">Bot Active</span>
          <div class="toggle" id="toggle-active" onclick="toggleActive()">
            <div class="toggle-knob"></div>
          </div>
        </div>
        <button class="btn btn-primary" onclick="saveConfig()">Save Config</button>
      </div>
    </div>

    <!-- Connection -->
    <div class="card">
      <div class="card-header">Connection</div>
      <div class="conn-body">
        <div class="conn-status">
          <div class="dot" id="conn-dot"></div>
          <span id="conn-text">Not connected</span>
        </div>
        <button class="btn btn-primary" id="btn-start" onclick="startBot()">Connect Userbot</button>
        <button class="btn btn-ghost" onclick="stopBot()">Disconnect</button>
        <div class="hint" style="font-size:9px">Make sure you ran: node bot.js --login</div>
      </div>
    </div>

  </div>

  <!-- Right Panel -->
  <div class="right-panel">
    <div class="card" style="flex:1">
      <div class="card-header">
        Activity Log
        <button class="btn btn-ghost btn-sm" onclick="clearLogs()">Clear</button>
      </div>
      <div class="log-list" id="log-list">
        <div class="empty-log">No activity yet</div>
      </div>
    </div>
  </div>

  <!-- Instructions -->
  <div class="card instructions">
    <div class="card-header">Setup Guide</div>
    <div class="steps">
      <div class="step"><span class="step-num">01</span><span class="step-text">Get API_ID & API_HASH from my.telegram.org → API Development Tools</span></div>
      <div class="step"><span class="step-num">02</span><span class="step-text">Run <code>node bot.js --login</code> and enter your phone number + code</span></div>
      <div class="step"><span class="step-num">03</span><span class="step-text">Enter source & destination group IDs, click Save Config, then Connect</span></div>
      <div class="step"><span class="step-num">04</span><span class="step-text">Toggle Bot Active. Messages from source will auto-forward to destination</span></div>
    </div>
  </div>
</main>

<script>
  let mediaOn = true;
  let activeOn = false;

  async function api(path, method='GET', body=null) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    const r = await fetch(path, opts);
    return r.json();
  }

  function toggleMedia() {
    mediaOn = !mediaOn;
    const el = document.getElementById('toggle-media');
    el.classList.toggle('on', mediaOn);
  }

  function toggleActive() {
    activeOn = !activeOn;
    const el = document.getElementById('toggle-active');
    el.classList.toggle('on', activeOn);
    el.classList.toggle('green', activeOn);
  }

  async function saveConfig() {
    const cfg = {
      sourceChat: document.getElementById('sourceChat').value.trim(),
      destChat: document.getElementById('destChat').value.trim(),
      keywords: document.getElementById('keywords').value.trim(),
      forwardMedia: mediaOn,
      isActive: activeOn,
    };
    await api('/api/config', 'POST', cfg);
    showToast('Config saved ✓');
  }

  async function startBot() {
    document.getElementById('btn-start').textContent = 'Connecting...';
    const res = await api('/api/start', 'POST');
    if (res.ok) {
      document.getElementById('conn-dot').classList.add('active');
      document.getElementById('conn-text').textContent = 'Connected as @' + (res.username || 'user');
      document.getElementById('bot-username').textContent = '@' + (res.username || 'user');
      document.getElementById('btn-start').textContent = 'Reconnect';
    } else {
      showToast('Error: ' + (res.error || 'Failed'), true);
      document.getElementById('btn-start').textContent = 'Connect Userbot';
    }
  }

  async function stopBot() {
    await api('/api/stop', 'POST');
    document.getElementById('conn-dot').classList.remove('active');
    document.getElementById('conn-text').textContent = 'Disconnected';
  }

  async function clearLogs() {
    await api('/api/logs', 'DELETE');
    document.getElementById('log-list').innerHTML = '<div class="empty-log">No activity yet</div>';
  }

  function renderLogs(logs) {
    const el = document.getElementById('log-list');
    if (!logs.length) { el.innerHTML = '<div class="empty-log">No activity yet</div>'; return; }
    el.innerHTML = logs.map(l => \`
      <div class="log-item">
        <span class="log-status \${l.status}">\${l.status}</span>
        <div style="min-width:0;flex:1">
          <div class="log-from">\${l.from} · \${l.time}</div>
          <div class="log-text">\${l.text || '[media]'}</div>
        </div>
      </div>
    \`).join('');
  }

  function showToast(msg, err=false) {
    const t = document.createElement('div');
    t.textContent = msg;
    Object.assign(t.style, {
      position:'fixed', bottom:'24px', right:'24px', zIndex:9999,
      padding:'10px 18px', borderRadius:'6px', fontSize:'11px',
      fontFamily:'inherit', letterSpacing:'0.1em',
      background: err ? 'rgba(248,113,113,0.15)' : 'rgba(52,211,153,0.15)',
      border: \`1px solid \${err ? 'rgba(248,113,113,0.4)' : 'rgba(52,211,153,0.4)'}\`,
      color: err ? '#f87171' : '#34d399',
      backdropFilter:'blur(10px)',
    });
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2500);
  }

  async function poll() {
    try {
      const data = await api('/api/state');
      document.getElementById('stat-forwarded').textContent = data.stats.forwarded;
      document.getElementById('stat-failed').textContent = data.stats.failed;
      document.getElementById('stat-skipped').textContent = data.stats.skipped;
      renderLogs(data.logs);

      const statusDot = document.getElementById('status-dot');
      const statusText = document.getElementById('status-text');
      if (data.config.isActive) {
        statusDot.classList.add('active');
        statusText.textContent = 'Active';
      } else {
        statusDot.classList.remove('active');
        statusText.textContent = 'Inactive';
      }

      if (data.botUsername) {
        document.getElementById('bot-username').textContent = '@' + data.botUsername;
        document.getElementById('conn-dot').classList.toggle('active', data.isRunning);
        document.getElementById('conn-text').textContent = data.isRunning ? 'Connected as @' + data.botUsername : 'Not connected';
      }

      // Sync form
      document.getElementById('sourceChat').value = data.config.sourceChat || '';
      document.getElementById('destChat').value = data.config.destChat || '';
      document.getElementById('keywords').value = data.config.keywords || '';
      if (data.config.forwardMedia !== mediaOn) { mediaOn = data.config.forwardMedia; document.getElementById('toggle-media').classList.toggle('on', mediaOn); }
      if (data.config.isActive !== activeOn) { activeOn = data.config.isActive; const el = document.getElementById('toggle-active'); el.classList.toggle('on', activeOn); el.classList.toggle('green', activeOn); }
    } catch(e) {}
  }

  poll();
  setInterval(poll, 3000);
</script>
</body>
</html>`;
}

// ─── HTTP API SERVER ──────────────────────────────────────────────────────────
function createServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost`);
    const pathname = url.pathname;

    // CORS
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/json");

    const body = () =>
      new Promise((resolve) => {
        let data = "";
        req.on("data", (c) => (data += c));
        req.on("end", () => {
          try { resolve(JSON.parse(data)); } catch { resolve({}); }
        });
      });

    if (pathname === "/" || pathname === "/dashboard") {
      res.setHeader("Content-Type", "text/html");
      res.end(getDashboardHTML());
      return;
    }

    if (pathname === "/api/state" && req.method === "GET") {
      res.end(JSON.stringify({
        isRunning: state.isRunning,
        botUsername: state.botUsername,
        logs: state.logs,
        stats: state.stats,
        config: state.config,
      }));
      return;
    }

    if (pathname === "/api/config" && req.method === "POST") {
      const cfg = await body();
      Object.assign(state.config, cfg);
      if (state.isRunning && client) attachHandler();
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === "/api/start" && req.method === "POST") {
      try {
        await startForwarder();
        res.end(JSON.stringify({ ok: true, username: state.botUsername }));
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (pathname === "/api/stop" && req.method === "POST") {
      if (client) { await client.disconnect(); client = null; state.isRunning = false; }
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === "/api/logs" && req.method === "DELETE") {
      state.logs = [];
      state.stats = { forwarded: 0, failed: 0, skipped: 0 };
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Not found" }));
  });

  server.listen(CONFIG.DASHBOARD_PORT, () => {
    console.log(`\n🌐 Dashboard: http://localhost:${CONFIG.DASHBOARD_PORT}`);
    console.log(`📡 API ready\n`);
  });
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────
async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--login")) {
    await login();
    return;
  }

  console.log(`
╔══════════════════════════════════╗
║   TG FORWARDER — Starting up...  ║
╚══════════════════════════════════╝
  `);

  createServer();

  // Auto-start if session exists
  if (fs.existsSync(CONFIG.SESSION_FILE) && CONFIG.API_ID && CONFIG.API_HASH) {
    console.log("🔄 Session found, auto-connecting...");
    try {
      await startForwarder();
    } catch (err) {
      console.warn("⚠️  Auto-connect failed:", err.message);
      console.warn("   Open dashboard and click 'Connect Userbot'");
    }
  } else {
    console.log("ℹ️  No session found. Run:  node bot.js --login");
  }
}

main().catch(console.error);
