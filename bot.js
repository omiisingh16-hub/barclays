/**
 * TG FORWARDER — Single File Bot
 * Forward messages without "Forwarded from" tag
 * Config settable from UI dashboard
 */

"use strict";

const { TelegramClient } = require("telegram");
const { StringSession }  = require("telegram/sessions");
const { NewMessage }     = require("telegram/events");
const readline = require("readline");
const http     = require("http");
const fs       = require("fs");

// ─── LOAD .env ────────────────────────────────────────────────────────────────
if (fs.existsSync(".env")) {
  fs.readFileSync(".env", "utf8").split("\n").forEach((line) => {
    const [k, ...v] = line.split("=");
    if (k && v.length) process.env[k.trim()] = v.join("=").trim();
  });
}

// ─── STATE ────────────────────────────────────────────────────────────────────
const state = {
  isRunning: false,
  botUsername: "",
  logs: [],
  stats: { forwarded: 0, failed: 0, skipped: 0 },
  config: {
    sourceChat:   process.env.SOURCE_CHAT   || "",
    destChat:     process.env.DEST_CHAT     || "",
    keywords:     process.env.KEYWORDS      || "",
    forwardMedia: process.env.FORWARD_MEDIA !== "false",
    isActive:     false,
  },
};

let client = null;

// ─── LOGGER ───────────────────────────────────────────────────────────────────
function addLog(from, text, status, reason = "") {
  const entry = {
    id: Math.random().toString(36).slice(2),
    time: new Date().toLocaleTimeString(),
    from, text: (text || "").slice(0, 120), status, reason
  };
  state.logs.unshift(entry);
  if (state.logs.length > 300) state.logs = state.logs.slice(0, 300);
  state.stats[status]++;
  console.log(`[${status.toUpperCase()}] ${from}: ${entry.text}`);
}

// ─── LOGIN ────────────────────────────────────────────────────────────────────
async function login() {
  console.log("\n🔐 Telegram Login\n");
  const rl  = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((r) => rl.question(q, r));
  const tgClient = new TelegramClient(
    new StringSession(""),
    Number(process.env.API_ID),
    process.env.API_HASH,
    { connectionRetries: 5 }
  );
  await tgClient.start({
    phoneNumber: () => ask("📱 Phone number (+91...): "),
    password:    () => ask("🔑 2FA Password (Enter if none): "),
    phoneCode:   () => ask("📨 Telegram Code: "),
    onError:     (e) => console.error(e),
  });
  const session = tgClient.session.save();
  fs.writeFileSync(".session", session, "utf8");
  console.log("\n✅ Session saved to .session file");
  console.log("Now run: node bot.js\n");
  rl.close();
  await tgClient.disconnect();
  process.exit(0);
}

// ─── ATTACH HANDLER ───────────────────────────────────────────────────────────
function attachHandler() {
  if (!client) return;

  // Clear all previous handlers
  client._eventBuilders = [];

  client.addEventHandler(async (event) => {
    if (!state.config.isActive) return;
    if (!state.config.sourceChat || !state.config.destChat) return;

    const msg = event.message;
    if (!msg) return;

    // Only handle messages from source chat
    const chatUsername = event.chat?.username ? "@" + event.chat.username : "";
    const chatId       = String(event.chat?.id || "");
    const sourceLower  = state.config.sourceChat.toLowerCase().replace("@", "");
    const chatUserLow  = chatUsername.toLowerCase().replace("@", "");

    if (chatUserLow !== sourceLower && chatId !== state.config.sourceChat) return;

    const text      = msg.message || msg.text || "";
    const chatTitle = event.chat?.title || event.chat?.username || "Unknown";
    const hasMedia  = !!msg.media;

    // Media filter
    if (hasMedia && !state.config.forwardMedia) {
      addLog(chatTitle, "[media]", "skipped", "Media forwarding off");
      return;
    }

    // Keyword filter
    const kws = state.config.keywords
      .split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
    if (kws.length > 0 && !kws.some((kw) => text.toLowerCase().includes(kw))) {
      addLog(chatTitle, text || "[media]", "skipped", "No keyword match");
      return;
    }

    // Send without forward tag
    try {
      if (hasMedia) {
        await client.sendFile(state.config.destChat, {
          file: msg.media,
          caption: msg.message || "",
          forceDocument: false,
        });
      } else {
        await client.sendMessage(state.config.destChat, { message: text });
      }
      addLog(chatTitle, text || "[media]", "forwarded");
    } catch (err) {
      addLog(chatTitle, text || "[media]", "failed", err.message);
    }
  }, new NewMessage({}));

  console.log(`📡 Listening: ${state.config.sourceChat} → ${state.config.destChat}`);
}

// ─── START BOT ────────────────────────────────────────────────────────────────
async function startBot() {
  if (state.isRunning) return;

  const sessionStr = process.env.TELEGRAM_SESSION ||
    (fs.existsSync(".session") ? fs.readFileSync(".session", "utf8").trim() : "");

  if (!sessionStr) throw new Error("No session found. Run: node bot.js --login");

  client = new TelegramClient(
    new StringSession(sessionStr),
    Number(process.env.API_ID),
    process.env.API_HASH,
    { connectionRetries: 5, autoReconnect: true }
  );

  await client.connect();
  const me = await client.getMe();
  state.botUsername = me.username || me.firstName || "User";
  state.isRunning   = true;
  console.log(`✅ Connected as @${state.botUsername}`);

  attachHandler();
}

// ─── DASHBOARD HTML ───────────────────────────────────────────────────────────
function html() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>TG Forwarder</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;600;700&display=swap');
:root{--bg:#07090f;--bdr:rgba(99,179,237,.1);--acc:#63b3ed;--grn:#68d391;--red:#fc8181;--ylw:#f6ad55;--txt:#e2e8f0;--mut:rgba(226,232,240,.4);--dim:rgba(226,232,240,.12)}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'JetBrains Mono',monospace;background:var(--bg);color:var(--txt);min-height:100vh}
body::before{content:'';position:fixed;inset:0;background-image:linear-gradient(rgba(99,179,237,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(99,179,237,.025) 1px,transparent 1px);background-size:36px 36px;pointer-events:none;z-index:0}
header{position:sticky;top:0;z-index:100;border-bottom:1px solid var(--bdr);background:rgba(7,9,15,.9);backdrop-filter:blur(12px);padding:13px 28px;display:flex;align-items:center;justify-content:space-between}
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
input[type=text]{width:100%;background:rgba(0,0,0,.45);border:1px solid rgba(99,179,237,.1);border-radius:6px;padding:8px 11px;font-family:inherit;font-size:11px;color:var(--txt);outline:none;transition:border-color .2s}
input[type=text]:focus{border-color:rgba(99,179,237,.4)}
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
.log-item{padding:10px 17px;border-bottom:1px solid rgba(99,179,237,.04);display:flex;gap:11px;align-items:flex-start;transition:background .15s}
.log-item:hover{background:rgba(99,179,237,.02)}
.badge{font-size:8px;letter-spacing:.15em;font-weight:700;padding:2px 6px;border-radius:3px;white-space:nowrap;margin-top:1px;flex-shrink:0}
.badge.forwarded{color:var(--acc);background:rgba(99,179,237,.1)}
.badge.failed{color:var(--red);background:rgba(252,129,129,.1)}
.badge.skipped{color:var(--ylw);background:rgba(246,173,85,.1)}
.log-from{font-size:9px;color:var(--dim);margin-bottom:2px}
.log-txt{font-size:11px;color:rgba(226,232,240,.65);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:520px}
.empty{padding:60px 20px;text-align:center;font-size:10px;letter-spacing:.2em;color:var(--dim);text-transform:uppercase}
.conn-row{display:flex;align-items:center;gap:8px;font-size:10px;color:var(--mut)}
.toast{position:fixed;bottom:24px;right:24px;z-index:9999;padding:10px 18px;border-radius:6px;font-size:11px;font-family:inherit;letter-spacing:.1em;backdrop-filter:blur(10px)}
@media(max-width:800px){.grid{grid-template-columns:1fr}.stats{grid-template-columns:repeat(3,1fr)}}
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
            <input type="text" id="sourceChat" placeholder="@groupusername or -100123..."/>
            <div class="hint">Group jahan se forward karna hai</div>
          </div>
          <div>
            <label>Destination Group</label>
            <input type="text" id="destChat" placeholder="@mygroup or -100123..."/>
            <div class="hint">Group jahan forward karna hai</div>
          </div>
          <div>
            <label>Keywords Filter</label>
            <input type="text" id="keywords" placeholder="crypto, news, alert"/>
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
    const o={method,headers:{'Content-Type':'application/json'}};
    if(body) o.body=JSON.stringify(body);
    const r=await fetch(path,o); return r.json();
  }

  function toggleMedia(){
    mediaOn=!mediaOn;
    document.getElementById('tog-media').classList.toggle('on',mediaOn);
  }

  function toggleActive(){
    activeOn=!activeOn;
    const el=document.getElementById('tog-active');
    el.classList.toggle('on',activeOn);
    el.classList.toggle('grn',activeOn);
  }

  async function saveConfig(){
    const cfg={
      sourceChat:   document.getElementById('sourceChat').value.trim(),
      destChat:     document.getElementById('destChat').value.trim(),
      keywords:     document.getElementById('keywords').value.trim(),
      forwardMedia: mediaOn,
      isActive:     activeOn,
    };
    const res = await api('/api/config','POST',cfg);
    if(res.ok) toast('Config saved ✓');
    else toast('Save failed ✗', true);
  }

  async function startBot(){
    document.getElementById('btn-start').textContent='Connecting...';
    const res=await api('/api/start','POST');
    if(res.ok){
      document.getElementById('conn-dot').classList.add('on');
      document.getElementById('conn-txt').textContent='Connected as @'+(res.username||'user');
      document.getElementById('bot-user').textContent='@'+(res.username||'user');
      document.getElementById('btn-start').textContent='⚡ Reconnect';
      toast('Connected ✓');
    } else {
      toast('Error: '+(res.error||'Failed'),true);
      document.getElementById('btn-start').textContent='⚡ Connect Userbot';
    }
  }

  async function stopBot(){
    await api('/api/stop','POST');
    document.getElementById('conn-dot').classList.remove('on');
    document.getElementById('conn-txt').textContent='Disconnected';
    toast('Disconnected');
  }

  async function clearLogs(){
    await api('/api/logs','DELETE');
    document.getElementById('log-list').innerHTML='<div class="empty">No activity yet</div>';
  }

  function renderLogs(logs){
    const el=document.getElementById('log-list');
    if(!logs||!logs.length){el.innerHTML='<div class="empty">No activity yet</div>';return;}
    el.innerHTML=logs.map(l=>\`
      <div class="log-item">
        <span class="badge \${l.status}">\${l.status}</span>
        <div style="min-width:0;flex:1">
          <div class="log-from">\${l.from} · \${l.time}</div>
          <div class="log-txt">\${l.text||'[media]'}</div>
        </div>
      </div>
    \`).join('');
  }

  function toast(msg,err=false){
    const t=document.createElement('div');
    t.className='toast'; t.textContent=msg;
    t.style.cssText='background:'+(err?'rgba(252,129,129,.15)':'rgba(104,211,145,.15)')+';border:1px solid '+(err?'rgba(252,129,129,.4)':'rgba(104,211,145,.4)')+';color:'+(err?'#fc8181':'#68d391');
    document.body.appendChild(t);
    setTimeout(()=>t.remove(),2500);
  }

  function syncUI(data){
    document.getElementById('s-fwd').textContent  = data.stats.forwarded;
    document.getElementById('s-fail').textContent = data.stats.failed;
    document.getElementById('s-skip').textContent = data.stats.skipped;
    renderLogs(data.logs);

    const active=data.config.isActive;
    document.getElementById('status-dot').classList.toggle('on',active);
    document.getElementById('status-txt').textContent=active?'Active':'Inactive';

    if(data.isRunning){
      document.getElementById('conn-dot').classList.add('on');
      document.getElementById('conn-txt').textContent='Connected as @'+data.botUsername;
      document.getElementById('bot-user').textContent='@'+data.botUsername;
      document.getElementById('btn-start').textContent='⚡ Reconnect';
    }

    ['sourceChat','destChat','keywords'].forEach(f=>{
      const el=document.getElementById(f);
      if(document.activeElement!==el) el.value=data.config[f]||'';
    });

    if(data.config.forwardMedia!==mediaOn){
      mediaOn=data.config.forwardMedia;
      document.getElementById('tog-media').classList.toggle('on',mediaOn);
    }
    if(data.config.isActive!==activeOn){
      activeOn=data.config.isActive;
      const el=document.getElementById('tog-active');
      el.classList.toggle('on',activeOn);
      el.classList.toggle('grn',activeOn);
    }
  }

  async function poll(){try{syncUI(await api('/api/state'));}catch(e){}}
  poll();
  setInterval(poll,3000);
</script>
</body>
</html>`;
}

// ─── HTTP SERVER ──────────────────────────────────────────────────────────────
function createServer() {
  const PORT = Number(process.env.PORT || 3000);

  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    res.setHeader("Access-Control-Allow-Origin", "*");

    const body = () => new Promise((resolve) => {
      let d = "";
      req.on("data", (c) => (d += c));
      req.on("end", () => { try { resolve(JSON.parse(d)); } catch { resolve({}); } });
    });

    if (pathname === "/" || pathname === "/dashboard") {
      res.setHeader("Content-Type", "text/html");
      res.end(html());
      return;
    }

    res.setHeader("Content-Type", "application/json");

    if (pathname === "/api/state" && req.method === "GET") {
      res.end(JSON.stringify({ isRunning: state.isRunning, botUsername: state.botUsername, logs: state.logs, stats: state.stats, config: state.config }));
      return;
    }

    if (pathname === "/api/config" && req.method === "POST") {
      Object.assign(state.config, await body());
      if (state.isRunning) attachHandler();
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === "/api/start" && req.method === "POST") {
      try {
        await startBot();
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
      state.logs  = [];
      state.stats = { forwarded: 0, failed: 0, skipped: 0 };
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Not found" }));
  });

  server.listen(PORT, () => console.log(`\n🌐 Dashboard: http://localhost:${PORT}\n`));
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────
async function main() {
  if (process.argv.includes("--login")) { await login(); return; }

  console.log("╔══════════════════════════════╗");
  console.log("║   TG FORWARDER — Starting    ║");
  console.log("╚══════════════════════════════╝\n");

  createServer();

  const sessionStr = process.env.TELEGRAM_SESSION ||
    (fs.existsSync(".session") ? fs.readFileSync(".session", "utf8").trim() : "");

  if (sessionStr && process.env.API_ID && process.env.API_HASH) {
    console.log("🔄 Auto-connecting...");
    try { await startBot(); } catch (e) { console.warn("⚠️  Auto-connect failed:", e.message); }
  } else {
    console.log("ℹ️  Open dashboard and click Connect Userbot");
  }
}

main().catch(console.error);
