/**
 * TELEGRAM USERBOT FORWARDER — RAILWAY FIXED
 */

"use strict";

const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { NewMessage } = require("telegram/events");
const readline = require("readline");
const http = require("http");
const fs = require("fs");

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
  API_ID: Number(process.env.API_ID || "0"),
  API_HASH: process.env.API_HASH || "",
  SESSION_FILE: process.env.SESSION_FILE || ".session",
  SOURCE_CHAT: process.env.SOURCE_CHAT || "",
  DEST_CHAT: process.env.DEST_CHAT || "",
  KEYWORDS: process.env.KEYWORDS || "",
  FORWARD_MEDIA: process.env.FORWARD_MEDIA !== "false",
  DASHBOARD_PORT: Number(process.env.PORT || 3000),
};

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

  const session = tgClient.session.save();
  fs.writeFileSync(CONFIG.SESSION_FILE, session, "utf8");
  console.log(`\n✅ Logged in! Session saved to ${CONFIG.SESSION_FILE}`);
  console.log("📋 Copy this session string for Railway deployment:");
  console.log("\n========== COPY THIS ==========");
  console.log(session);
  console.log("================================\n");
  console.log("Now run: node bot.js\n");
  rl.close();
  await tgClient.disconnect();
  process.exit(0);
}

// ✅ FIXED: Railway environment variable se bhi session read karega
function getSessionString() {
  // Pehle Railway environment variable check karo
  if (process.env.SESSION_STRING) {
    console.log("✅ Using SESSION_STRING from environment variable");
    return process.env.SESSION_STRING;
  }
  // Agar nahi hai toh TELEGRAM_SESSION check karo
  if (process.env.TELEGRAM_SESSION) {
    console.log("✅ Using TELEGRAM_SESSION from environment variable");
    return process.env.TELEGRAM_SESSION;
  }
  // Last mein file se read karo
  if (fs.existsSync(CONFIG.SESSION_FILE)) {
    console.log("✅ Using session from file");
    return fs.readFileSync(CONFIG.SESSION_FILE, "utf8").trim();
  }
  return null;
}

async function startForwarder() {
  if (state.isRunning) return;

  if (!CONFIG.API_ID || !CONFIG.API_HASH) {
    throw new Error("API_ID and API_HASH are required");
  }

  const sessionString = getSessionString();
  
  if (!sessionString) {
    throw new Error("No session found. Run locally: node bot.js --login, then add SESSION_STRING to Railway env");
  }

  client = new TelegramClient(
    new StringSession(sessionString),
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

  if (!sourceChat || !destChat) {
    console.log("⚠️ Source or destination chat not configured");
    return;
  }

  if (client.removeEventHandler) client.removeEventHandler(null);

  client.addEventHandler(async (event) => {
    if (!state.config.isActive) return;

    const msg = event.message;
    if (!msg) return;

    const text = msg.text || msg.message || "";
    const chatTitle = event.chat?.title || event.chat?.username || "Unknown";
    const hasMedia = !!(msg.photo || msg.video || msg.document || msg.audio || msg.sticker || msg.voice);

    if (hasMedia && !state.config.forwardMedia) {
      addLog(chatTitle, "[media]", "skipped", "Media forwarding off");
      return;
    }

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

    try {
      await client.forwardMessages(state.config.destChat, {
        messages: [msg.id],
        fromPeer: state.config.sourceChat,
      });
      addLog(chatTitle, text || "[media]", "forwarded");
    } catch (err) {
      addLog(chatTitle, text || "[media]", "failed", err.message);
    }
  }, new NewMessage({ chats: [state.config.sourceChat] }));

  console.log(`📡 Listening: ${sourceChat} → ${destChat}`);
}

// Railway health check server
function createHealthServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost`);
    const pathname = url.pathname;

    res.setHeader("Access-Control-Allow-Origin", "*");

    if (pathname === "/" || pathname === "/health") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        status: "ok",
        running: state.isRunning,
        bot: state.botUsername,
        stats: state.stats,
        config: {
          source: state.config.sourceChat,
          destination: state.config.destChat,
        }
      }));
      return;
    }

    if (pathname === "/api/state" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json");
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
      const body = await new Promise((resolve) => {
        let data = "";
        req.on("data", (c) => (data += c));
        req.on("end", () => {
          try { resolve(JSON.parse(data)); } catch { resolve({}); }
        });
      });
      Object.assign(state.config, body);
      if (state.isRunning && client) attachHandler();
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === "/api/start" && req.method === "POST") {
      res.setHeader("Content-Type", "application/json");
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
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === "/api/logs" && req.method === "DELETE") {
      state.logs = [];
      state.stats = { forwarded: 0, failed: 0, skipped: 0 };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.statusCode = 404;
    res.end("Not found");
  });

  server.listen(CONFIG.DASHBOARD_PORT, "0.0.0.0", () => {
    console.log(`\n🌐 Health check: http://0.0.0.0:${CONFIG.DASHBOARD_PORT}`);
    console.log(`✅ Railway deployment ready\n`);
  });
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--login")) {
    await login();
    return;
  }

  console.log(`
╔══════════════════════════════════╗
║   TG FORWARDER — Railway Ready   ║
╚══════════════════════════════════╝
  `);

  // Start HTTP server first (Railway needs this)
  createHealthServer();

  // Auto-start if session exists
  const sessionString = getSessionString();
  if (sessionString && CONFIG.API_ID && CONFIG.API_HASH) {
    console.log("🔄 Session found, auto-connecting...");
    try {
      await startForwarder();
      console.log("✅ Forwarder active!");
    } catch (err) {
      console.warn("⚠️ Auto-connect failed:", err.message);
    }
  } else {
    console.log("ℹ️ No session found.");
    console.log("1. Run locally: node bot.js --login");
    console.log("2. Add SESSION_STRING to Railway environment variables");
  }
}

main().catch(console.error);