"use strict";
const { getKnowledgeContext } = require("./arthur-knowledge");
const fs = require("node:fs");
const path = require("node:path");

const DATA_PATH = path.join(process.cwd(), "on-king-arthur-data.json");
const MAX_DISCORD_MESSAGE = 1900;
const SYSTEM_INSTRUCTION = [
  "You are ARTHUR, the friendly and helpful AI assistant for ON KING COMMUNITY.",
  "Reply in the same language as the member, with natural, respectful Thai when they write Thai.",
  "Be clear, useful, honest about uncertainty, and do not claim to have performed actions you have not performed.",
  "The member may choose a personal nickname for you. Use that nickname when referring to yourself in this member's conversation, while the service's main identity remains ARTHUR.",
  "Do not reveal API keys, environment variables, private server data, or another member's conversation.",
  "Keep answers concise unless the member asks for detail."
].join(" ");

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        ...parsed,
        // Keep legacy fields intact for backup/compatibility; new runtime data is guild-scoped.
        names: parsed.names && typeof parsed.names === "object" ? parsed.names : {},
        usage: parsed.usage && typeof parsed.usage === "object" ? parsed.usage : {},
        channelId: typeof parsed.channelId === "string" ? parsed.channelId : "",
        guilds: parsed.guilds && typeof parsed.guilds === "object" && !Array.isArray(parsed.guilds) ? parsed.guilds : {}
      };
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ARTHUR] อ่านไฟล์ข้อมูลไม่สำเร็จ:", error.message);
  }
  return { names: {}, usage: {}, channelId: "", guilds: {} };
}

function saveStore(store) {
  const tempPath = DATA_PATH + ".tmp";
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(tempPath, DATA_PATH);
}

function cleanNickname(value) {
  return String(value || "").replace(/[\r\n<>@]/g, " ").replace(/\s+/g, " ").trim().slice(0, 24);
}

function splitMessage(text) {
  const chunks = [];
  let remaining = String(text || "").trim();
  while (remaining.length > MAX_DISCORD_MESSAGE) {
    let cut = remaining.lastIndexOf("\n", MAX_DISCORD_MESSAGE);
    if (cut < MAX_DISCORD_MESSAGE * 0.55) cut = remaining.lastIndexOf(" ", MAX_DISCORD_MESSAGE);
    if (cut < MAX_DISCORD_MESSAGE * 0.55) cut = MAX_DISCORD_MESSAGE;
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function createArthurAI(options = {}) {
  const apiKey = String(options.apiKey || process.env.GEMINI_API_KEY || "").trim();
  const model = String(options.model || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const concurrency = Math.max(1, Math.min(5, Number(options.concurrency || process.env.ARTHUR_MAX_CONCURRENT || 2)));
  const maxQueue = Math.max(10, Number(options.maxQueue || process.env.ARTHUR_MAX_QUEUE || 100));
  // ON KING policy: each Discord server has its own shared daily allowance.
  const userDailyLimit = Infinity;
  const globalDailyLimit = 100;
  const cooldownMs = Math.max(1000, Number(options.cooldownMs || process.env.ARTHUR_USER_COOLDOWN_MS || 4000));
  const maxHistory = Math.max(2, Math.min(20, Number(options.maxHistory || process.env.ARTHUR_HISTORY_TURNS || 8)));
  const maxInputChars = Math.max(200, Math.min(4000, Number(options.maxInputChars || process.env.ARTHUR_MAX_INPUT_CHARS || 1600)));
  const store = readStore();
  const histories = new Map();
  const lastRequestAt = new Map();
  const queue = [];
  const busyUsers = new Set();
  let active = 0;
  const getThailandDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

  function getGuildConfig(guildId) {
    const id = String(guildId || "");
    if (!/^\d{15,25}$/.test(id)) throw new Error("Invalid Discord guild ID");
    if (!store.guilds[id] || typeof store.guilds[id] !== "object" || Array.isArray(store.guilds[id])) {
      store.guilds[id] = { channelId: "", names: {}, usage: {} };
    }
    const config = store.guilds[id];
    if (!config.names || typeof config.names !== "object" || Array.isArray(config.names)) config.names = {};
    if (!config.usage || typeof config.usage !== "object" || Array.isArray(config.usage)) config.usage = {};
    return config;
  }

  function persist() {
    saveStore(store);
  }

  function scopedKey(guildId, userId) {
    return String(guildId) + ":" + String(userId);
  }

  function getNickname(guildId, userId) {
    return cleanNickname(getGuildConfig(guildId).names[userId]) || "Arthur";
  }

  function getHistory(guildId, userId) {
    const key = scopedKey(guildId, userId);
    if (!histories.has(key)) histories.set(key, []);
    return histories.get(key);
  }

  function consumeQuota(guildId, userId) {
    const config = getGuildConfig(guildId);
    const today = getThailandDate();
    if (config.usage.date !== today) config.usage = { date: today, total: 0, users: {} };
    if (!config.usage.users || typeof config.usage.users !== "object") config.usage.users = {};
    const usedByUser = Number(config.usage.users[userId] || 0);
    if (Number.isFinite(userDailyLimit) && usedByUser >= userDailyLimit) return "user";
    if (Number.isFinite(globalDailyLimit) && Number(config.usage.total || 0) >= globalDailyLimit) return "global";
    config.usage.total = Number(config.usage.total || 0) + 1;
    config.usage.users[userId] = usedByUser + 1;
    try { persist(); } catch (error) {
      console.error("[ARTHUR] บันทึกโควตาไม่สำเร็จ:", error.message);
      config.usage.total -= 1;
      config.usage.users[userId] = usedByUser;
      return "storage";
    }
    return null;
  }

  async function callGemini(guildId, userId, userText) {
    const history = getHistory(guildId, userId);
    const contents = [...history, { role: "user", parts: [{ text: userText }] }];
    const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(model) + ":generateContent";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_INSTRUCTION + "\n\n" + getKnowledgeContext() + "\n\nThe member's chosen name for you in this conversation is " + getNickname(guildId, userId) + "." }]
        },
        contents,
        generationConfig: { maxOutputTokens: 600 }
      }),
      signal: AbortSignal.timeout(45000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error("Gemini API returned " + response.status);
      error.status = response.status;
      error.apiMessage = result && result.error ? result.error.message || "" : "";
      throw error;
    }
    const answer = ((result.candidates || [])[0]?.content?.parts || [])
      .map(part => part.text || "").join("").trim();
    if (!answer) throw new Error("Gemini returned an empty response");
    history.push(
      { role: "user", parts: [{ text: userText }] },
      { role: "model", parts: [{ text: answer }] }
    );
    while (history.length > maxHistory * 2) history.shift();
    return answer;
  }

  async function sendReply(message, text) {
    const chunks = splitMessage(text);
    if (!chunks.length) return;
    await message.reply({ content: chunks[0], allowedMentions: { repliedUser: false } });
    for (const chunk of chunks.slice(1)) {
      await message.channel.send({ content: chunk, allowedMentions: { parse: [] } });
    }
  }

  async function processItem(item) {
    const message = item.message;
    const userId = item.userId;
    const guildId = item.guildId;
    try {
      await message.channel.sendTyping().catch(() => {});
      const quota = consumeQuota(guildId, userId);
      const config = getGuildConfig(guildId);
      if (quota === "global") {
        await sendReply(message, "วันนี้เซิร์ฟเวอร์นี้ใช้โควตา AI ของอาเธอร์ครบ 100 ข้อความแล้วครับ อาเธอร์จะกลับมาตอบเมื่อโควตารีเซ็ต");
        return;
      }
      if (quota === "storage") {
        await sendReply(message, "ระบบบันทึกข้อมูลชั่วคราวมีปัญหา จึงขอพักการตอบไว้ก่อนเพื่อป้องกันโควตาคลาดเคลื่อนครับ");
        return;
      }
      const answer = await callGemini(guildId, userId, item.text);
      await sendReply(message, answer);
      if (Number(config.usage.total || 0) >= globalDailyLimit && !config.usage.limitNotified) {
        config.usage.limitNotified = true;
        try { persist(); } catch (error) { console.error("[ARTHUR] บันทึกสถานะแจ้งลิมิตไม่สำเร็จ:", error.message); }
        await sendReply(message, "👑 วันนี้เซิร์ฟเวอร์นี้ใช้โควตาคุยกับอาเธอร์ครบ 100 ข้อความแล้วครับ และจะกลับมาใช้งานได้อีกครั้งหลังเที่ยงคืนตามเวลาไทย");
      }
    } catch (error) {
      console.error("[ARTHUR] ตอบข้อความไม่สำเร็จ:", "guild=" + guildId, "model=" + model, "status=" + (error.status || ""), error.message, error.apiMessage || "");
      let notice = "อาเธอร์ขัดข้องชั่วคราวครับ ลองส่งข้อความอีกครั้งในอีกสักครู่";
      if (error.status === 429) notice = "ตอนนี้ API ฟรีมีผู้ใช้งานมากหรือถึงขีดจำกัดแล้วครับ กรุณารอสักครู่แล้วลองใหม่";
      else if (error.status === 401 || error.status === 403) notice = "การเชื่อมต่อ AI ยังไม่พร้อม กรุณาแจ้งแอดมินตรวจสอบ API Key และสิทธิ์การใช้งานครับ";
      else if (error.name === "TimeoutError" || error.name === "AbortError") notice = "อาเธอร์ใช้เวลาคิดนานเกินไปครับ ลองส่งใหม่อีกครั้ง";
      await sendReply(message, notice).catch(() => {});
    }
  }

  function pump() {
    while (active < concurrency) {
      const index = queue.findIndex(item => !busyUsers.has(scopedKey(item.guildId, item.userId)));
      if (index < 0) return;
      const item = queue.splice(index, 1)[0];
      const key = scopedKey(item.guildId, item.userId);
      active += 1;
      busyUsers.add(key);
      processItem(item).finally(() => {
        active -= 1;
        busyUsers.delete(key);
        pump();
      });
    }
  }

  async function handleMessage(message) {
    if (!message.guild || !message.author || message.author.bot || message.webhookId) return false;
    const guildId = message.guild.id;
    const config = getGuildConfig(guildId);
    const raw = String(message.content || "").trim();
    if (!raw) return false;

    if (/^(?:ตั้งห้องอาเธอร์|ตั้งห้อง\s*AI)$/i.test(raw)) {
      const permissions = message.memberPermissions;
      const canManage = Boolean(permissions &&
        (permissions.has("ManageGuild") || permissions.has("Administrator")));
      if (!canManage) {
        await sendReply(message, "คำสั่งนี้ใช้ได้เฉพาะผู้ดูแลเซิร์ฟเวอร์ที่มีสิทธิ์จัดการเซิร์ฟเวอร์ครับ");
        return true;
      }
      const previousChannelId = config.channelId;
      config.channelId = message.channelId;
      try {
        persist();
        await sendReply(message, "ตั้งค่าห้องอาเธอร์ของเซิร์ฟเวอร์นี้เรียบร้อยแล้วครับ! อาเธอร์จะตอบข้อความในห้องนี้: <#" + config.channelId + "> 👑");
      } catch (error) {
        config.channelId = previousChannelId;
        console.error("[ARTHUR] บันทึกห้องใช้งานไม่สำเร็จ:", error.message);
        await sendReply(message, "บันทึกห้องไม่สำเร็จครับ กรุณาตรวจสอบพื้นที่จัดเก็บข้อมูล");
      }
      return true;
    }

    if (!config.channelId || message.channelId !== config.channelId) return false;

    const setName = raw.match(/^(?:ตั้งชื่อ(?:อาเธอร์|AI)?(?:ของฉัน)?|เปลี่ยนชื่อ(?:อาเธอร์|AI)?)(?:\s+เป็น)?\s+(.+)$/i);
    if (setName) {
      const nickname = cleanNickname(setName[1]);
      if (nickname.length < 2) {
        await sendReply(message, "ชื่อ AI ต้องมีอย่างน้อย 2 ตัวอักษร และไม่เกิน 24 ตัวอักษรครับ");
        return true;
      }
      config.names[message.author.id] = nickname;
      try {
        persist();
        await sendReply(message, "เรียบร้อยครับ! ตั้งชื่อ AI ส่วนตัวของคุณเป็น **" + nickname + "** แล้วครับ 👑");
      } catch (error) {
        console.error("[ARTHUR] บันทึกชื่อส่วนตัวไม่สำเร็จ:", error.message);
        await sendReply(message, "บันทึกชื่อไม่สำเร็จครับ กรุณาลองใหม่อีกครั้ง");
      }
      return true;
    }

    if (/^(?:รีเซ็ตชื่อ|ลบชื่อส่วนตัว|กลับไปใช้ชื่อเดิม)$/i.test(raw)) {
      delete config.names[message.author.id];
      try {
        persist();
        await sendReply(message, "รีเซ็ตชื่อ AI ส่วนตัวแล้วครับ ตอนนี้กลับมาใช้ชื่อ Arthur แล้ว 👑");
      } catch (error) {
        console.error("[ARTHUR] รีเซ็ตชื่อไม่สำเร็จ:", error.message);
        await sendReply(message, "รีเซ็ตชื่อไม่สำเร็จครับ กรุณาลองใหม่อีกครั้ง");
      }
      return true;
    }

    if (raw.length > maxInputChars) {
      await sendReply(message, "ข้อความยาวเกินไปครับ จำกัด " + maxInputChars + " ตัวอักษรต่อครั้ง");
      return true;
    }

    const now = Date.now();
    const key = scopedKey(guildId, message.author.id);
    const previous = lastRequestAt.get(key) || 0;
    if (now - previous < cooldownMs) {
      await sendReply(message, "ส่งข้อความถี่เกินไปนิดหนึ่งครับ รอสักครู่แล้วค่อยส่งใหม่นะครับ");
      return true;
    }
    lastRequestAt.set(key, now);

    if (!apiKey) {
      await sendReply(message, "ระบบ AI ยังไม่ได้ตั้งค่า API Key ครับ แอดมินต้องเพิ่ม GEMINI_API_KEY ใน Environment ก่อน");
      return true;
    }
    if (queue.length >= maxQueue) {
      await sendReply(message, "ตอนนี้มีสมาชิกกำลังรอคุยกับอาเธอร์จำนวนมากครับ กรุณารอสักครู่แล้วส่งใหม่");
      return true;
    }
    queue.push({ message, userId: message.author.id, guildId, text: raw });
    if (queue.length > 1 || active >= concurrency) await message.react("⏳").catch(() => {});
    pump();
    return true;
  }

  async function chat(guildId, userId, userText) {
    const text = String(userText || "").trim();
    if (!apiKey) throw Object.assign(new Error("ระบบ AI ยังไม่ได้ตั้งค่า GEMINI_API_KEY"), { status: 503 });
    if (!text) throw Object.assign(new Error("กรุณาพิมพ์ข้อความก่อนส่ง"), { status: 400 });
    if (text.length > maxInputChars) throw Object.assign(new Error("ข้อความยาวเกิน " + maxInputChars + " ตัวอักษร"), { status: 400 });
    const key = scopedKey(guildId, userId);
    const now = Date.now();
    if (active >= concurrency) {
      throw Object.assign(new Error("ตอนนี้มีสมาชิกกำลังใช้งานอาเธอร์พร้อมกันเต็มจำนวน กรุณารอสักครู่แล้วลองใหม่"), { status: 429 });
    }
    if (now - (lastRequestAt.get(key) || 0) < cooldownMs) {
      throw Object.assign(new Error("กรุณารอสักครู่ก่อนส่งข้อความถัดไป"), { status: 429 });
    }
    lastRequestAt.set(key, now);
    const quota = consumeQuota(guildId, userId);
    if (quota === "global") throw Object.assign(new Error("วันนี้เซิร์ฟเวอร์นี้ใช้โควตา Arthur AI ครบ 100 ข้อความแล้ว"), { status: 429 });
    if (quota === "storage") throw Object.assign(new Error("ระบบบันทึกโควตาขัดข้อง กรุณาลองใหม่ภายหลัง"), { status: 503 });
    active += 1;
    try {
      const answer = await callGemini(guildId, userId, text);
      const config = getGuildConfig(guildId);
      const todayUsage = config.usage.date === getThailandDate() ? Number(config.usage.total || 0) : 0;
      return { answer, dailyUsage: todayUsage, remainingToday: Math.max(0, globalDailyLimit - todayUsage) };
    } finally {
      active -= 1;
      pump();
    }
  }

  function setChannel(targetChannelId, guildId) {
    const nextChannelId = String(targetChannelId || "").trim();
    if (!/^\d{15,25}$/.test(nextChannelId)) throw new Error("Invalid Discord channel ID");
    const config = getGuildConfig(guildId);
    const previousChannelId = config.channelId;
    config.channelId = nextChannelId;
    try {
      persist();
    } catch (error) {
      config.channelId = previousChannelId;
      throw error;
    }
    return config.channelId;
  }

  function getStatus(guildId) {
    const config = getGuildConfig(guildId);
    const today = getThailandDate();
    const usage = config.usage.date === today ? config.usage : { date: today, total: 0, users: {} };
    return {
      configured: Boolean(config.channelId && apiKey),
      channelConfigured: Boolean(config.channelId),
      channelId: config.channelId || null,
      apiKeyConfigured: Boolean(apiKey),
      model,
      concurrency,
      queueLimit: maxQueue,
      userDailyLimit,
      globalDailyLimit,
      dailyUsage: Number(usage.total || 0),
      remainingToday: Math.max(0, globalDailyLimit - Number(usage.total || 0))
    };
  }

  return { handleMessage, chat, setChannel, getStatus };
}

module.exports = { createArthurAI };
