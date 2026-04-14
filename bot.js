"use strict";

const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { NewMessage } = require("telegram/events");
const readline = require("readline");
const http = require("http");
const fs = require("fs");

// ENV LOAD
if (fs.existsSync(".env")) {
  fs.readFileSync(".env", "utf8")
    .split("\n")
    .forEach((line) => {
      const [k, ...v] = line.split("=");
      if (k && v.length) process.env[k.trim()] = v.join("=").trim();
    });
}

const CONFIG = {
  API_ID: Number(process.env.API_ID || "0"),
  API_HASH: process.env.API_HASH || "",
  SESSION: process.env.TELEGRAM_SESSION || "",
  DASHBOARD_PORT: Number(process.env.PORT || 3000),
};

const state = {
  isRunning: false,
  logs: [],
  stats: { forwarded: 0, failed: 0, skipped: 0 },
  config: {
    sourceChat: "",
    destChat: "",
    keywords: "",
    forwardMedia: true,
    isActive: false,
  },
  botUsername: "",
};

let client = null;
let resolvedSourceId = null;

// LOGGER
function addLog(from, text, status) {
  const entry = {
    id: Math.random().toString(36).slice(2),
    time: new Date().toLocaleTimeString(),
    from,
    text: (text || "").slice(0, 120),
    status,
  };
  state.logs.unshift(entry);
  if (state.logs.length > 300) state.logs.pop();
  state.stats[status]++;
}

// LOGIN
async function login() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, res));

  const tgClient = new TelegramClient(
    new StringSession(""),
    CONFIG.API_ID,
    CONFIG.API_HASH,
    { connectionRetries: 5 }
  );

  await tgClient.start({
    phoneNumber: () => ask("Phone: "),
    password: () => ask("2FA: "),
    phoneCode: () => ask("Code: "),
  });

  const session = tgClient.session.save();
  console.log("\n🔥 COPY THIS SESSION STRING ↓↓↓\n");
  console.log(session);
  console.log("\nPaste in .env as TELEGRAM_SESSION\n");
  process.exit(0);
}

// RESOLVE SOURCE ID — BigInt safe
async function resolveSource() {
  const src = state.config.sourceChat?.trim();
  if (!src) {
    resolvedSourceId = null;
    return;
  }
  try {
    const entity = await client.getEntity(src);
    // ✅ BigInt safe conversion
    resolvedSourceId = BigInt(entity.id).toString();
    console.log("✅ Source resolved:", src, "→ ID:", resolvedSourceId);
  } catch (e) {
    console.log("❌ Source resolve failed:", e.message);
    resolvedSourceId = null;
  }
}

// START
async function startForwarder() {
  if (state.isRunning) return;

  if (!CONFIG.SESSION) {
    throw new Error("❌ TELEGRAM_SESSION missing in env");
  }

  client = new TelegramClient(
    new StringSession(CONFIG.SESSION),
    CONFIG.API_ID,
    CONFIG.API_HASH,
    { connectionRetries: 5 }
  );

  await client.connect();

  // ✅ Dialogs load karo — bina iske gramjs updates miss karta hai
  await client.getDialogs({ limit: 100 });
  console.log("✅ Dialogs loaded");

  const me = await client.getMe();
  state.botUsername = me.username || "user";

  await resolveSource();
  attachHandler();
  state.isRunning = true;
}

// HANDLER
function attachHandler() {
  client.removeEventHandler();

  client.addEventHandler(async (event) => {
    if (!state.config.isActive) return;

    const msg = event.message;
    if (!msg) return;

    // ✅ BigInt safe peer ID extraction
    let msgPeerId = null;
    try {
      if (msg.peerId?.channelId != null) {
        msgPeerId = BigInt(msg.peerId.channelId).toString();
      } else if (msg.peerId?.chatId != null) {
        msgPeerId = BigInt(msg.peerId.chatId).toString();
      } else if (msg.peerId?.userId != null) {
        msgPeerId = BigInt(msg.peerId.userId).toString();
      }
    } catch (e) {
      msgPeerId = null;
    }

    // Debug log — console mein dikhega
    console.log("📨 Msg from PeerID:", msgPeerId, "| Source ID:", resolvedSourceId);

    // ✅ Source filter
    if (resolvedSourceId && msgPeerId !== resolvedSourceId) return;

    const text = msg.text || msg.message || "";
    const chat =
      event.chat?.title ||
      msgPeerId ||
      "Unknown";

    // Keyword filter
    if (state.config.keywords) {
      const kws = state.config.keywords.split(",").map((k) => k.trim().toLowerCase());
      if (!kws.some((k) => text.toLowerCase().includes(k))) {
        addLog(chat, text, "skipped");
        return;
      }
    }

    try {
      if (msg.media) {
        if (!state.config.forwardMedia) {
          addLog(chat, "[media]", "skipped");
          return;
        }
        await client.sendFile(state.config.destChat, {
          file: msg.media,
          caption: text,
        });
      } else {
        await client.sendMessage(state.config.destChat, { message: text });
      }
      addLog(chat, text || "[media]", "forwarded");
      console.log("✅ Forwarded:", text?.slice(0, 60) || "[media]");
    } catch (e) {
      addLog(chat, text, "failed");
      console.log("❌ Forward failed:", e.message);
    }

  }, new NewMessage({}));

  console.log("✅ Handler attached");
}

function getDashboardHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>TG Forwarder</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600;700&display=swap');
:root{--bg:#07090f;--bdr:rgba(99,179,237,.1);--acc:#63b3ed;--grn:#68d391;--red:#fc8181;--ylw:#f6ad55;--txt:#e2e8f0;--mut:rgba(226,232,240,.4);--dim:rgba(226,232,240,.12)}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'JetBrains Mono',monospace;background:var(--bg);color:var(--txt);min-height:100vh}
body::before{content:'';position:fixed;inset:0;background-image:linear-gradient(rgba(99,179,237,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(99,179,237,.025) 1px,transparent 1px);background-size:36px 36px;pointer-events:none;z-index:0}
header{position:sticky;top:0;z-index:100;border-bottom:1px solid var(--bdr);background:rgba(7,9,15,.92);backdrop-filter:blur(12px);padding:13px 28px;display:flex;align-items:center;justify-content:space-between}
.logo{display:flex;align-items:center;gap:11px}
.logo-icon{width:32px;height:32px;border-radius:7px;border:1px solid rgba(99,179,237,.25);background:rgba(99,179,237,.06);display:flex;align-items:center;justify-content:center}
.logo-name{font-size:11px;font-weight:700;letter-spacing:.22em;color:var(--acc);text-transform:uppercase}
.logo-sub{font-size:9px;color:var(--dim);letter-spacing:.15em;margin-top:1px}
.pill{display:flex;align-items:center;gap:7px;padding:5px 13px;border:1px solid var(--bdr);border-radius:20px;font-size:9px;letter-spacing:.2em;color:var(--mut);text-transform:uppercase}
.dot{width:6px;height:6px;border-radius:50%;background:var(--dim);transition:.3s}
.dot.on{background:var(--grn);box-shadow:0 0 8px var(--grn)}
.wrap{position:relative;z-index:1;max-width:1080px;margin:0 auto;padding:26px 22px}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:20px}
.stat{border:1px solid var(--bdr);border-radius:10px;padding:18px 20px;background:rgba(13,17,23,.7)}
.stat-lbl{font-size:9px;letter-spacing:.25em;color:var(--mut);text-transform:uppercase;margin-bottom:8px}
.stat-val{font-size:38px;font-weight:700;line-height:1}
.c-blue{color:var(--acc);text-shadow:0 0 24px rgba(99,179,237,.35)}
.c-red{color:var(--red);text-shadow:0 0 24px rgba(252,129,129,.35)}
.c-ylw{color:var(--ylw);text-shadow:0 0 24px rgba(246,173,85,.35)}
.grid{display:grid;grid-template-columns:320px 1fr;gap:16px}
.card{border:1px solid var(--bdr);border-radius:10px;background:rgba(13,17,23,.75);backdrop-filter:blur(8px);overflow:hidden;margin-bottom:16px}
.card:last-child{margin-bottom:0}
.card-hd{padding:12px 17px;border-bottom:1px solid var(--bdr);font-size:9px;letter-spacing:.3em;color:var(--mut);text-transform:uppercase;display:flex;align-items:center;justify-content:space-between}
.card-body{padding:17px;display:flex;flex-direction:column;gap:13px}
label{font-size:9px;letter-spacing:.18em;color:var(--mut);text-transform:uppercase;display:block;margin-bottom:5px}
input[type=text]{width:100%;background:rgba(0,0,0,.45);border:1px solid rgba(99,179,237,.1);border-radius:6px;padding:8px 11px;font-family:inherit;font-size:12px;color:var(--txt);outline:none;transition:border-color .2s}
input[type=text]:focus{border-color:rgba(99,179,237,.5);background:rgba(0,0,0,.6)}
input[type=text]::placeholder{color:var(--dim)}
.hint{font-size:9px;color:var(--dim);margin-top:3px}
.tog-row{display:flex;align-items:center;justify-content:space-between}
.tog-lbl{font-size:10px;letter-spacing:.14em;color:var(--mut);text-transform:uppercase}
.tog{width:38px;height:20px;border-radius:10px;border:1px solid rgba(99,179,237,.15);background:rgba(0,0,0,.4);position:relative;cursor:pointer;transition:.25s;flex-shrink:0}
.tog.on{background:rgba(99,179,237,.15);border-color:rgba(99,179,237,.4)}
.tog.on.grn{background:rgba(104,211,145,.15);border-color:rgba(104,211,145,.4)}
.tog-knob{position:absolute;top:3px;left:3px;width:12px;height:12px;border-radius:50%;background:var(--dim);transition:.25s}
.tog.on .tog-knob{transform:translateX(18px);background:var(--acc)}
.tog.on.grn .tog-knob{background:var(--grn)}
.btn{width:100%;padding:9px;font-family:inherit;font-size:10px;letter-spacing:.18em;text-transform:uppercase;border-radius:6px;cursor:pointer;transition:.2s;font-weight:600}
.btn-blue{background:rgba(99,179,237,.07);border:1px solid rgba(99,179,237,.3);color:var(--acc)}
.btn-blue:hover{background:rgba(99,179,237,.13)}
.btn-grn{background:rgba(104,211,145,.07);border:1px solid rgba(104,211,145,.3);color:var(--grn)}
.btn-grn:hover{background:rgba(104,211,145,.13)}
.btn-ghost{background:transparent;border:1px solid var(--bdr);color:var(--mut)}
.btn-ghost:hover{border-color:rgba(99,179,237,.2);color:var(--acc)}
.btn-sm{width:auto;padding:4px 13px;font-size:9px}
.log-list{max-height:460px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:rgba(99,179,237,.12) transparent}
.log-item{padding:10px 17px;border-bottom:1px solid rgba(99,179,237,.04);display:flex;gap:11px;align-items:flex-start}
.badge{font-size:8px;letter-spacing:.15em;font-weight:700;padding:2px 6px;border-radius:3px;white-space:nowrap;margin-top:1px;flex-shrink:0}
.badge.forwarded{color:var(--acc);background:rgba(99,179,237,.1)}
.badge.failed{color:var(--red);background:rgba(252,129,129,.1)}
.badge.skipped{color:var(--ylw);background:rgba(246,173,85,.1)}
.log-from{font-size:9px;color:var(--dim);margin-bottom:2px}
.log-txt{font-size:11px;color:rgba(226,232,240,.65);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:520px}
.empty{padding:60px 20px;text-align:center;font-size:10px;letter-spacing:.2em;color:var(--dim);text-transform:uppercase}
.conn-row{display:flex;align-items:center;gap:8px;font-size:10px;color:var(--mut)}
.toast{position:fixed;bottom:24px;right:24px;z-index:9999;padding:10px 18px;border-radius:6px;font-size:11px;font-family:inherit;letter-spacing:.1em;backdrop-filter:blur(10px)}
@media(max-width:800px){.grid{grid-template-columns:1fr}}
</style>
</head>
<body>

<header>
  <div class="logo">
    <div class="logo-icon">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="#63b3ed">
        <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.248l-2.02 9.52c-.148.658-.537.818-1.084.508l-3-2.21-1.447 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.12l-6.871 4.326-2.962-.924c-.643-.204-.657-.643.136-.953l11.57-4.461c.537-.194 1.006.131.883.701z"/>
      </svg>
    </div>
    <div>
      <div class="logo-name">TG Forwarder</div>
      <div class="logo-sub" id="bot-user">not connected</div>
    </div>
  </div>
  <div class="pill">
    <div class="dot" id="status-dot"></div>
    <span id="status-txt">Inactive</span>
  </div>
</header>

<div class="wrap">
  <div class="stats">
    <div class="stat"><div class="stat-lbl">Forwarded</div><div class="stat-val c-blue" id="s-fwd">0</div></div>
    <div class="stat"><div class="stat-lbl">Failed</div><div class="stat-val c-red" id="s-fail">0</div></div>
    <div class="stat"><div class="stat-lbl">Skipped</div><div class="stat-val c-ylw" id="s-skip">0</div></div>
  </div>

  <div class="grid">
    <div>
      <div class="card">
        <div class="card-hd">Configuration</div>
        <div class="card-body">
          <div>
            <label>Source Group</label>
            <input type="text" id="sourceChat" placeholder="@groupusername or -100123..." autocomplete="off" spellcheck="false"/>
            <div class="hint">Group jahan se forward karna hai</div>
          </div>
          <div>
            <label>Destination Group</label>
            <input type="text" id="destChat" placeholder="@mygroup or -100123..." autocomplete="off" spellcheck="false"/>
            <div class="hint">Group jahan forward karna hai</div>
          </div>
          <div>
            <label>Keywords Filter</label>
            <input type="text" id="keywords" placeholder="crypto, news, alert" autocomplete="off"/>
            <div class="hint">Empty = sab forward karo</div>
          </div>
          <div class="tog-row">
            <span class="tog-lbl">Forward Media</span>
            <div class="tog on" id="tog-media" onclick="toggleMedia()"><div class="tog-knob"></div></div>
          </div>
          <div class="tog-row">
            <span class="tog-lbl">Bot Active</span>
            <div class="tog" id="tog-active" onclick="toggleActive()"><div class="tog-knob"></div></div>
          </div>
          <button class="btn btn-grn" onclick="saveConfig()">💾 Save Config</button>
        </div>
      </div>

      <div class="card">
        <div class="card-hd">Connection</div>
        <div class="card-body">
          <div class="conn-row">
            <div class="dot" id="conn-dot"></div>
            <span id="conn-txt">Not connected</span>
          </div>
          <button class="btn btn-blue" id="btn-start" onclick="startBot()">⚡ Connect Userbot</button>
          <button class="btn btn-ghost" onclick="stopBot()">Disconnect</button>
        </div>
      </div>
    </div>

    <div>
      <div class="card">
        <div class="card-hd">
          Activity Log
          <button class="btn btn-ghost btn-sm" onclick="clearLogs()">Clear</button>
        </div>
        <div class="log-list" id="log-list">
          <div class="empty">No activity yet</div>
        </div>
      </div>
    </div>
  </div>
</div>

<script>
  let mediaOn  = true;
  let activeOn = false;

  async function api(path, method='GET', body=null){
    const o = { method, headers: { 'Content-Type': 'application/json' } };
    if (body) o.body = JSON.stringify(body);
    const r = await fetch(path, o);
    return r.json();
  }

  function toggleMedia(){
    mediaOn = !mediaOn;
    document.getElementById('tog-media').classList.toggle('on', mediaOn);
  }

  function toggleActive(){
    activeOn = !activeOn;
    const el = document.getElementById('tog-active');
    el.classList.toggle('on', activeOn);
    el.classList.toggle('grn', activeOn);
  }

  async function saveConfig(){
    const src  = document.getElementById('sourceChat').value.trim();
    const dest = document.getElementById('destChat').value.trim();

    if (!src || !dest) {
      toast('Source aur Destination dono daalo!', true);
      return;
    }

    const cfg = {
      sourceChat:   src,
      destChat:     dest,
      keywords:     document.getElementById('keywords').value.trim(),
      forwardMedia: mediaOn,
      isActive:     activeOn,
    };

    try {
      const res = await api('/api/config', 'POST', cfg);
      if (res.ok) toast('Config saved ✓');
      else toast('Save failed: ' + (res.error || 'error'), true);
    } catch(e) {
      toast('Save failed: ' + e.message, true);
    }
  }

  async function startBot(){
    document.getElementById('btn-start').textContent = 'Connecting...';
    try {
      const res = await api('/api/start', 'POST');
      if (res.ok) {
        document.getElementById('conn-dot').classList.add('on');
        document.getElementById('conn-txt').textContent = 'Connected as @' + (res.username || 'user');
        document.getElementById('bot-user').textContent = '@' + (res.username || 'user');
        document.getElementById('btn-start').textContent = '⚡ Reconnect';
        toast('Connected ✓');
      } else {
        toast('Error: ' + (res.error || 'Failed'), true);
        document.getElementById('btn-start').textContent = '⚡ Connect Userbot';
      }
    } catch(e) {
      toast('Error: ' + e.message, true);
      document.getElementById('btn-start').textContent = '⚡ Connect Userbot';
    }
  }

  async function stopBot(){
    await api('/api/stop', 'POST');
    document.getElementById('conn-dot').classList.remove('on');
    document.getElementById('conn-txt').textContent = 'Disconnected';
    toast('Disconnected');
  }

  async function clearLogs(){
    await api('/api/logs', 'DELETE');
    document.getElementById('log-list').innerHTML = '<div class="empty">No activity yet</div>';
  }

  function renderLogs(logs){
    const el = document.getElementById('log-list');
    if (!logs || !logs.length) { el.innerHTML = '<div class="empty">No activity yet</div>'; return; }
    el.innerHTML = logs.map(l => \`
      <div class="log-item">
        <span class="badge \${l.status}">\${l.status}</span>
        <div style="min-width:0;flex:1">
          <div class="log-from">\${l.from} · \${l.time}</div>
          <div class="log-txt">\${l.text || '[media]'}</div>
        </div>
      </div>
    \`).join('');
  }

  function toast(msg, err=false){
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    t.style.cssText = 'background:' + (err?'rgba(252,129,129,.15)':'rgba(104,211,145,.15)') + ';border:1px solid ' + (err?'rgba(252,129,129,.4)':'rgba(104,211,145,.4)') + ';color:' + (err?'#fc8181':'#68d391');
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2500);
  }

  function pollUpdate(data){
    document.getElementById('s-fwd').textContent  = data.stats.forwarded;
    document.getElementById('s-fail').textContent = data.stats.failed;
    document.getElementById('s-skip').textContent = data.stats.skipped;
    renderLogs(data.logs);
    document.getElementById('status-dot').classList.toggle('on', data.config.isActive);
    document.getElementById('status-txt').textContent = data.config.isActive ? 'Active' : 'Inactive';
    if (data.isRunning && data.botUsername) {
      document.getElementById('conn-dot').classList.add('on');
      document.getElementById('conn-txt').textContent = 'Connected as @' + data.botUsername;
      document.getElementById('bot-user').textContent = '@' + data.botUsername;
      document.getElementById('btn-start').textContent = '⚡ Reconnect';
    }
  }

  async function loadFields(){
    try {
      const data = await api('/api/state');
      document.getElementById('sourceChat').value = data.config.sourceChat || '';
      document.getElementById('destChat').value   = data.config.destChat   || '';
      document.getElementById('keywords').value   = data.config.keywords   || '';
      mediaOn  = data.config.forwardMedia;
      activeOn = data.config.isActive;
      document.getElementById('tog-media').classList.toggle('on', mediaOn);
      document.getElementById('tog-active').classList.toggle('on', activeOn);
      document.getElementById('tog-active').classList.toggle('grn', activeOn);
      pollUpdate(data);
    } catch(e) {}
  }

  async function poll(){
    try { pollUpdate(await api('/api/state')); } catch(e) {}
  }

  loadFields();
  setInterval(poll, 3000);
</script>
</body>
</html>`;
}

// SERVER
function createServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");

    res.setHeader("Access-Control-Allow-Origin", "*");

    const getBody = () =>
      new Promise((resolve) => {
        let data = "";
        req.on("data", (c) => (data += c));
        req.on("end", () => {
          try { resolve(JSON.parse(data)); } catch { resolve({}); }
        });
      });

    if (url.pathname === "/") {
      res.setHeader("Content-Type", "text/html");
      res.end(getDashboardHTML());
      return;
    }

    if (url.pathname === "/api/state") {
      res.end(JSON.stringify(state));
      return;
    }

    if (url.pathname === "/api/config" && req.method === "POST") {
      const cfg = await getBody();
      Object.assign(state.config, cfg);

      // Config change hone pe source re-resolve karo
      if (state.isRunning) {
        await resolveSource();
        attachHandler();
      }

      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (url.pathname === "/api/start") {
      try {
        await startForwarder();
        res.end(JSON.stringify({ ok: true, username: state.botUsername }));
      } catch (e) {
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
      return;
    }

    if (url.pathname === "/api/stop") {
      if (client) await client.disconnect();
      state.isRunning = false;
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (url.pathname === "/api/logs" && req.method === "DELETE") {
      state.logs = [];
      state.stats = { forwarded: 0, failed: 0, skipped: 0 };
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  server.listen(CONFIG.DASHBOARD_PORT, () => {
    console.log(`✅ Dashboard: http://localhost:${CONFIG.DASHBOARD_PORT}`);
  });
}

// MAIN
const args = process.argv.slice(2);
if (args[0] === "login") {
  login();
} else {
  createServer();
}
