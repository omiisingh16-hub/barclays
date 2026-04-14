"use strict";

const { TelegramClient } = require("telegram");
const { StringSession } =require("telegram/sessions");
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
};

// ========== CONFIG FROM ENV ==========
const SOURCE_CHAT = process.env.SOURCE_CHAT || "";
const DEST_CHAT = process.env.DEST_CHAT || "";
const KEYWORDS = process.env.KEYWORDS || "";
const FORWARD_MEDIA = process.env.FORWARD_MEDIA !== "false";
const POLL_INTERVAL = Number(process.env.POLL_INTERVAL || 3000);

// Link replacements (optional)
const LINK_REPLACEMENTS = process.env.LINK_REPLACEMENTS ? JSON.parse(process.env.LINK_REPLACEMENTS) : {};

let client = null;
let lastMessageId = null;
let isActive = true;

function log(message, type = "info") {
  if (type === "error") {
    console.error(`[ERROR] ${new Date().toISOString()} - ${message}`);
  } else if (process.env.DEBUG === "true") {
    console.log(`[DEBUG] ${new Date().toISOString()} - ${message}`);
  }
}

function replaceLinks(text) {
  if (!text || Object.keys(LINK_REPLACEMENTS).length === 0) return text;
  let newText = text;
  for (const [oldLink, newLink] of Object.entries(LINK_REPLACEMENTS)) {
    const regex = new RegExp(oldLink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    newText = newText.replace(regex, newLink);
  }
  return newText;
}

async function startForwarder() {
  if (!CONFIG.SESSION || !SOURCE_CHAT || !DEST_CHAT) {
    console.error("❌ Missing env: TELEGRAM_SESSION, SOURCE_CHAT, DEST_CHAT required");
    process.exit(1);
  }

  client = new TelegramClient(
    new StringSession(CONFIG.SESSION),
    CONFIG.API_ID,
    CONFIG.API_HASH,
    { connectionRetries: 5 }
  );

  await client.connect();
  console.log("✅ Bot started");
  
  // Verify chats
  try {
    await client.getEntity(SOURCE_CHAT);
    await client.getEntity(DEST_CHAT);
  } catch(e) {
    console.error("❌ Chat verification failed:", e.message);
    process.exit(1);
  }
  
  // Polling loop
  setInterval(async () => {
    if (!isActive) return;
    
    try {
      const entity = await client.getEntity(SOURCE_CHAT);
      const messages = await client.getMessages(entity, { limit: 2 });
      if (messages.length === 0) return;
      
      const latestMsg = messages[0];
      if (lastMessageId === latestMsg.id) return;
      
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (lastMessageId && msg.id <= lastMessageId) continue;
        
        let text = msg.text || msg.message || "";
        
        // Keyword filter
        if (KEYWORDS) {
          const kws = KEYWORDS.toLowerCase().split(",");
          if (!kws.some(k => text.toLowerCase().includes(k.trim()))) continue;
        }
        
        // Replace links
        const finalText = replaceLinks(text);
        
        try {
          if (finalText) {
            await client.sendMessage(DEST_CHAT, { message: finalText });
          }
          if (msg.media && FORWARD_MEDIA) {
            await client.sendFile(DEST_CHAT, { file: msg.media, caption: finalText || "" });
          }
          log(`Forwarded: ${finalText?.slice(0, 50) || "[media]"}`);
        } catch (e) {
          log(`Forward failed: ${e.message}`, "error");
        }
      }
      
      lastMessageId = messages[0].id;
      
    } catch (e) {
      log(`Polling error: ${e.message}`, "error");
    }
  }, POLL_INTERVAL);
  
  console.log(`✅ Forwarding: ${SOURCE_CHAT} → ${DEST_CHAT}`);
}

async function login() {
  const readline = require("readline");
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

  console.log("\n🔥 SESSION STRING:\n", tgClient.session.save());
  process.exit(0);
}

const args = process.argv.slice(2);
if (args[0] === "login") {
  login();
} else {
  startForwarder().catch(console.error);
}