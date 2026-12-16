"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createArthurMultiAI } = require("./arthur-multi-ai");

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
        names: parsed.names && typeof parsed.names === "object" ? parsed.names : {},
        usage: parsed.usage && typeof parsed.usage === "object" ? parsed.usage : {},
        channelId: typeof parsed.channelId === "string" ? parsed.channelId : ""
      };
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ARTHUR] อ่านไฟล์ข้อมูลไม่สำเร็จ:", error.message);
  }
  return { names: {}, usage: {}, channelId: "" };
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
  const configuredChannelId = String(options.channelId || process.env.ARTHUR_CHANNEL_ID || "").trim();
  const multiAI = createArthurMultiAI(options);
  const model = "ARTHUR FREE MULTI-AI";
  const MEMORY_DIR = path.join(process.cwd(), "on-king-arthur-memory");
  const concurrency = Math.max(1, Math.min(5, Number(options.concurrency || process.env.ARTHUR_MAX_CONCURRENT || 2)));
  const maxQueue = Math.max(10, Number(options.maxQueue || process.env.ARTHUR_MAX_QUEUE || 100));
  // 0 or unset means no application-level daily limit; provider quotas still apply.
  // ON KING policy: no per-member daily cap; the whole server shares 100 AI requests per Thailand calendar day.
  const userDailyLimit = Infinity;
  const globalDailyLimit = 100;
  const cooldownMs = Math.max(1000, Number(options.cooldownMs || process.env.ARTHUR_USER_COOLDOWN_MS || 4000));
  const maxHistory = Math.max(2, Math.min(20, Number(options.maxHistory || process.env.ARTHUR_HISTORY_TURNS || 8)));
  const maxInputChars = Math.max(200, Math.min(4000, Number(options.maxInputChars || process.env.ARTHUR_MAX_INPUT_CHARS || 1600)));
  const store = readStore();
  let channelId = String(store.channelId || configuredChannelId).trim();
  const histories = new Map();
  const lastRequestAt = new Map();
  const queue = [];
  const busyUsers = new Set();
  let active = 0;
  const getThailandDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  let daily = store.usage.date === getThailandDate()
    ? store.usage
    : { date: getThailandDate(), total: 0, users: {} };

  function persist() {
    store.usage = daily;
    saveStore(store);
  }

  function getNickname(userId) {
    return cleanNickname(store.names[userId]) || "Arthur";
  }

  function getHistory(userId) {
    if (!histories.has(userId)) {
      let saved = [];
      if (/^\d{15,25}$/.test(String(userId))) {
        try {
          const filePath = path.join(MEMORY_DIR, String(userId) + ".json");
          const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
          if (Array.isArray(parsed)) {
            saved = parsed.filter(item => item && ["user", "assistant"].includes(item.role) && typeof item.content === "string").slice(-maxHistory * 2);
          }
        } catch (error) {
          if (error.code !== "ENOENT") console.error("[ARTHUR] อ่านความจำสมาชิกไม่สำเร็จ:", error.message);
        }
      }
      histories.set(userId, saved);
    }
    return histories.get(userId);
  }

  function persistHistory(userId, history) {
    if (!/^\d{15,25}$/.test(String(userId))) throw new Error("Invalid Discord user ID");
    fs.mkdirSync(MEMORY_DIR, { recursive: true, mode: 0o700 });
    const filePath = path.join(MEMORY_DIR, String(userId) + ".json");
    const tempPath = filePath + ".tmp";
    fs.writeFileSync(tempPath, JSON.stringify(history), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tempPath, filePath);
  }

  function clearHistory(userId) {
    histories.delete(userId);
    if (!/^\d{15,25}$/.test(String(userId))) return;
    const filePath = path.join(MEMORY_DIR, String(userId) + ".json");
    try { fs.rmSync(filePath, { force: true }); }
    catch (error) { console.error("[ARTHUR] ลบความจำสมาชิกไม่สำเร็จ:", error.message); }
  }

  function consumeQuota(userId) {
    const today = getThailandDate();
    if (daily.date !== today) daily = { date: today, total: 0, users: {} };
    const usedByUser = Number(daily.users[userId] || 0);
    if (Number.isFinite(userDailyLimit) && usedByUser >= userDailyLimit) return "user";
    if (Number.isFinite(globalDailyLimit) && Number(daily.total || 0) >= globalDailyLimit) return "global";
    daily.total = Number(daily.total || 0) + 1;
    daily.users[userId] = usedByUser + 1;
    try { persist(); } catch (error) {
      console.error("[ARTHUR] บันทึกโควตาไม่สำเร็จ:", error.message);
      daily.total -= 1;
      daily.users[userId] = usedByUser;
      return "storage";
    }
    return null;
  }

  async function callMultiAI(userId, userText) {
    const history = getHistory(userId);
    const result = await multiAI.generate({
      history,
      userText,
      systemInstruction: SYSTEM_INSTRUCTION +
        " The member's chosen name for you in this conversation is " + getNickname(userId) + "."
    });
    const answer = String(result?.answer || "").trim();
    if (!answer) throw new Error("All free AI providers returned an empty response");
    history.push(
      { role: "user", content: userText },
      { role: "assistant", content: answer }
    );
    while (history.length > maxHistory * 2) history.shift();
    try { persistHistory(userId, history); }
    catch (error) { console.error("[ARTHUR] บันทึกความจำไม่สำเร็จ:", error.message); }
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
    try {
      await message.channel.sendTyping().catch(() => {});
      const quota = consumeQuota(userId);
      if (quota === "global") {
        await sendReply(message, "ตอนนี้โควตา AI ฟรีของ ON KING เต็มแล้วครับ อาเธอร์จะกลับมาตอบเมื่อโควตารีเซ็ต");
        return;
      }
      if (quota === "storage") {
        await sendReply(message, "ระบบบันทึกข้อมูลชั่วคราวมีปัญหา จึงขอพักการตอบไว้ก่อนเพื่อป้องกันโควตาคลาดเคลื่อนครับ");
        return;
      }
      const answer = await callMultiAI(userId, item.text);
      await sendReply(message, answer);
      if (daily.total >= globalDailyLimit && !daily.limitNotified) {
        daily.limitNotified = true;
        try { persist(); } catch (error) { console.error("[ARTHUR] บันทึกสถานะแจ้งลิมิตไม่สำเร็จ:", error.message); }
        await sendReply(message, "👑 วันนี้ ON KING ใช้โควตาคุยกับอาเธอร์ครบ 100 ข้อความแล้วครับ ถึงลิมิตวันนี้แล้ว และจะกลับมาใช้งานได้อีกครั้งหลังเที่ยงคืนตามเวลาไทย");
      }
    } catch (error) {
      console.error("[ARTHUR] ตอบข้อความไม่สำเร็จ:", "model=" + model, "status=" + (error.status || ""), error.message, error.apiMessage || "");
      let notice = "อาเธอร์ขัดข้องชั่วคราวครับ ลองส่งข้อความอีกครั้งในอีกสักครู่";
      if (error.status === 429) notice = "ตอนนี้ API ฟรีมีผู้ใช้งานมากหรือถึงขีดจำกัดแล้วครับ กรุณารอสักครู่แล้วลองใหม่";
      else if (error.status === 401 || error.status === 403) notice = "การเชื่อมต่อ AI ยังไม่พร้อม กรุณาแจ้งแอดมินตรวจสอบ API Key และสิทธิ์การใช้งานครับ";
      else if (error.name === "TimeoutError" || error.name === "AbortError") notice = "อาเธอร์ใช้เวลาคิดนานเกินไปครับ ลองส่งใหม่อีกครั้ง";
      await sendReply(message, notice).catch(() => {});
    }
  }

  function pump() {
    while (active < concurrency) {
      const index = queue.findIndex(item => !busyUsers.has(item.userId));
      if (index < 0) return;
      const item = queue.splice(index, 1)[0];
      active += 1;
      busyUsers.add(item.userId);
      processItem(item).finally(() => {
        active -= 1;
        busyUsers.delete(item.userId);
        pump();
      });
    }
  }

  async function handleMessage(message) {
    if (!message.guild || !message.author || message.author.bot || message.webhookId) return false;
    const raw = String(message.content || "").trim();
    if (!raw) return false;

    // ผู้ดูแลสามารถพิมพ์คำสั่งนี้ในห้องที่ต้องการให้ ARTHUR ใช้งานได้
    if (/^(?:ตั้งห้องอาเธอร์|ตั้งห้อง\s*AI)$/i.test(raw)) {
      const permissions = message.memberPermissions;
      const canManage = Boolean(permissions &&
        (permissions.has("ManageGuild") || permissions.has("Administrator")));
      if (!canManage) {
        await sendReply(message, "คำสั่งนี้ใช้ได้เฉพาะผู้ดูแลเซิร์ฟเวอร์ที่มีสิทธิ์จัดการเซิร์ฟเวอร์ครับ");
        return true;
      }
      const previousChannelId = channelId;
      channelId = message.channelId;
      store.channelId = channelId;
      try {
        saveStore(store);
        await sendReply(message, "ตั้งค่าห้องอาเธอร์เรียบร้อยแล้วครับ! ต่อจากนี้อาเธอร์จะตอบข้อความในห้องนี้: <#" + channelId + "> 👑");
      } catch (error) {
        channelId = previousChannelId;
        store.channelId = previousChannelId;
        console.error("[ARTHUR] บันทึกห้องใช้งานไม่สำเร็จ:", error.message);
        await sendReply(message, "บันทึกห้องไม่สำเร็จครับ กรุณาตรวจสอบพื้นที่จัดเก็บข้อมูล");
      }
      return true;
    }

    if (!channelId || message.channelId !== channelId) return false;

    if (/^(?:ล้างความจำ|รีเซ็ตความจำ|ลบประวัติการคุย)$/i.test(raw)) {
      try {
        clearHistory(message.author.id);
        await sendReply(message, "ล้างความจำและประวัติการสนทนาของคุณเรียบร้อยแล้วครับ");
      } catch (error) {
        await sendReply(message, "ล้างความจำไม่สำเร็จครับ กรุณาลองใหม่อีกครั้ง");
      }
      return true;
    }

    const setName = raw.match(/^(?:ตั้งชื่อ(?:อาเธอร์|AI)?(?:ของฉัน)?|เปลี่ยนชื่อ(?:อาเธอร์|AI)?)(?:\s+เป็น)?\s+(.+)$/i);
    if (setName) {
      const nickname = cleanNickname(setName[1]);
      if (nickname.length < 2) {
        await sendReply(message, "ชื่อ AI ต้องมีอย่างน้อย 2 ตัวอักษร และไม่เกิน 24 ตัวอักษรครับ");
        return true;
      }
      store.names[message.author.id] = nickname;
      try {
        saveStore(store);
        await sendReply(message, "เรียบร้อยครับ! ตั้งชื่อ AI ส่วนตัวของคุณเป็น **" + nickname + "** แล้วครับ 👑");
      } catch (error) {
        console.error("[ARTHUR] บันทึกชื่อส่วนตัวไม่สำเร็จ:", error.message);
        await sendReply(message, "บันทึกชื่อไม่สำเร็จครับ กรุณาลองใหม่อีกครั้ง");
      }
      return true;
    }

    if (/^(?:รีเซ็ตชื่อ|ลบชื่อส่วนตัว|กลับไปใช้ชื่อเดิม)$/i.test(raw)) {
      delete store.names[message.author.id];
      try {
        saveStore(store);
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
    const previous = lastRequestAt.get(message.author.id) || 0;
    if (now - previous < cooldownMs) {
      await sendReply(message, "ส่งข้อความถี่เกินไปนิดหนึ่งครับ รอสักครู่แล้วค่อยส่งใหม่นะครับ");
      return true;
    }
    lastRequestAt.set(message.author.id, now);

    if (!multiAI.hasProvider()) {
      await sendReply(message, "ระบบ AI ฟรีของ Arthur ยังไม่ได้เชื่อมต่อครับ แอดมินต้องตั้งค่า OPENROUTER_API_KEY หรือเปิดใช้งาน Cloudflare Workers AI แผนฟรีก่อน");
      return true;
    }
    if (queue.length >= maxQueue) {
      await sendReply(message, "ตอนนี้มีสมาชิกกำลังรอคุยกับอาเธอร์จำนวนมากครับ กรุณารอสักครู่แล้วส่งใหม่");
      return true;
    }
    queue.push({ message, userId: message.author.id, text: raw });
    if (queue.length > 1 || active >= concurrency) await message.react("⏳").catch(() => {});
    pump();
    return true;
  }

  function setChannel(targetChannelId) {
    const nextChannelId = String(targetChannelId || "").trim();
    if (!/^\d{15,25}$/.test(nextChannelId)) throw new Error("Invalid Discord channel ID");
    const previousChannelId = channelId;
    const previousStoreChannelId = store.channelId;
    channelId = nextChannelId;
    store.channelId = nextChannelId;
    try {
      saveStore(store);
    } catch (error) {
      channelId = previousChannelId;
      store.channelId = previousStoreChannelId || "";
      throw error;
    }
    return channelId;
  }

  return {
    handleMessage,
    setChannel,
    getStatus() {
      return {
        configured: Boolean(channelId && multiAI.hasProvider()),
        channelConfigured: Boolean(channelId),
        apiKeyConfigured: multiAI.hasProvider(),
        model,
        multiAI: multiAI.getStatus(),
        concurrency,
        queueLimit: maxQueue,
        userDailyLimit,
        globalDailyLimit
      };
    }
  };
}

module.exports = { createArthurAI };
