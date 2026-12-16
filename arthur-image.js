"use strict";

const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");

const USAGE_PATH = path.join(process.cwd(), "on-king-arthur-image-usage.json");
const MODEL = String(process.env.ARTHUR_IMAGE_MODEL || "gemini-3.1-flash-image").trim();
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const COOLDOWN_MS = Math.max(10000, Number(process.env.ARTHUR_IMAGE_COOLDOWN_MS || 45000));
const USER_DAILY_LIMIT = Math.max(1, Number(process.env.ARTHUR_IMAGE_USER_DAILY_LIMIT || 3));
const GUILD_DAILY_LIMIT = Math.max(1, Number(process.env.ARTHUR_IMAGE_GUILD_DAILY_LIMIT || 30));
const MAX_CONCURRENT = Math.max(1, Math.min(4, Number(process.env.ARTHUR_IMAGE_MAX_CONCURRENT || 2)));
const MAX_QUEUE = Math.max(1, Number(process.env.ARTHUR_IMAGE_MAX_QUEUE || 20));

function todayThailand() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date());
}

function readUsage() {
  try {
    const value = JSON.parse(fs.readFileSync(USAGE_PATH, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ARTHUR IMAGE] อ่านโควตาไม่สำเร็จ:", error.message);
    return {};
  }
}

function saveUsage(value) {
  const temp = USAGE_PATH + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, USAGE_PATH);
}

function createArthurImage(options = {}) {
  const apiKey = String(options.apiKey || process.env.GEMINI_API_KEY || "").trim();
  const model = String(options.model || MODEL).trim();
  const usage = readUsage();
  const lastRequest = new Map();
  let active = 0;
  const waiters = [];

  function guildUsage(guildId) {
    const today = todayThailand();
    if (!usage[guildId] || usage[guildId].date !== today) {
      usage[guildId] = { date: today, total: 0, users: {} };
    }
    if (!usage[guildId].users || typeof usage[guildId].users !== "object") usage[guildId].users = {};
    return usage[guildId];
  }

  async function acquire() {
    if (active < MAX_CONCURRENT) {
      active += 1;
      return;
    }
    if (waiters.length >= MAX_QUEUE) throw Object.assign(new Error("ตอนนี้มีสมาชิกกำลังสร้างภาพจำนวนมาก กรุณารอสักครู่แล้วลองใหม่ครับ"), { status: 429 });
    await new Promise(resolve => waiters.push(resolve));
    active += 1;
  }

  function release() {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) next();
  }

  async function downloadSource(attachment) {
    if (!attachment || !/^image\/(png|jpeg|jpg|webp|heic|heif)$/i.test(String(attachment.contentType || ""))) {
      throw Object.assign(new Error("กรุณาแนบไฟล์รูปภาพ PNG, JPG, WEBP หรือ HEIC ครับ"), { status: 400 });
    }
    if (Number(attachment.size || 0) > MAX_INPUT_BYTES) {
      throw Object.assign(new Error("รูปต้นฉบับต้องมีขนาดไม่เกิน 8 MB ครับ"), { status: 413 });
    }
    const response = await fetch(attachment.url, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error("ดาวน์โหลดรูปต้นฉบับจาก Discord ไม่สำเร็จ");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_INPUT_BYTES) {
      throw Object.assign(new Error("รูปต้นฉบับว่างเปล่าหรือมีขนาดเกิน 8 MB ครับ"), { status: 413 });
    }
    const mimeType = String(attachment.contentType || "image/png").toLowerCase().replace("image/jpg", "image/jpeg");
    return { bytes, mimeType };
  }

  async function callGemini(prompt, source) {
    if (!apiKey) throw Object.assign(new Error("ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Environment ของโฮสต์ครับ"), { status: 503 });
    const parts = [{ text: prompt }];
    if (source) parts.push({ inlineData: { mimeType: source.mimeType, data: source.bytes.toString("base64") } });
    const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          imageConfig: { aspectRatio: "1:1", imageSize: "1K" }
        }
      }),
      signal: AbortSignal.timeout(120000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload?.error?.message || "Gemini Image API returned " + response.status);
      error.status = response.status;
      throw error;
    }
    const responseParts = payload?.candidates?.[0]?.content?.parts || [];
    const imagePart = responseParts.find(part => part.inlineData?.data || part.inline_data?.data);
    if (!imagePart) {
      const reason = payload?.candidates?.[0]?.finishReason || payload?.promptFeedback?.blockReason || "NO_IMAGE";
      throw Object.assign(new Error("โมเดลไม่ส่งภาพกลับมา (" + reason + ") กรุณาปรับคำอธิบายแล้วลองใหม่ครับ"), { status: 422 });
    }
    const inline = imagePart.inlineData || imagePart.inline_data;
    let buffer = Buffer.from(inline.data, "base64");
    let mimeType = inline.mimeType || inline.mime_type || "image/png";
    let extension = mimeType.includes("webp") ? "webp" : mimeType.includes("jpeg") ? "jpg" : "png";
    if (buffer.length > MAX_OUTPUT_BYTES) {
      buffer = await sharp(buffer).webp({ quality: 88 }).toBuffer();
      extension = "webp";
    }
    if (buffer.length > MAX_OUTPUT_BYTES) {
      throw Object.assign(new Error("ไฟล์ภาพที่สร้างมีขนาดใหญ่เกินข้อจำกัด Discord ครับ"), { status: 413 });
    }
    const note = responseParts.filter(part => part.text).map(part => part.text).join("\n").trim();
    return { buffer, filename: "arthur-created." + extension, note };
  }

  async function handle(interaction) {
    if (!interaction.isChatInputCommand?.() || !["imagine", "imagine-edit"].includes(interaction.commandName)) return false;
    if (!interaction.inGuild()) {
      await interaction.reply({ content: "Arthur Image Creator ใช้งานได้ภายในเซิร์ฟเวอร์ Discord เท่านั้นครับ", ephemeral: true });
      return true;
    }

    const prompt = String(interaction.options.getString("prompt", true) || "").trim();
    if (prompt.length < 3 || prompt.length > 1200) {
      await interaction.reply({ content: "คำอธิบายภาพต้องมี 3–1,200 ตัวอักษรครับ", ephemeral: true });
      return true;
    }
    const sourceAttachment = interaction.commandName === "imagine-edit"
      ? interaction.options.getAttachment("image", true)
      : null;

    const now = Date.now();
    const key = interaction.guildId + ":" + interaction.user.id;
    const previous = lastRequest.get(key) || 0;
    if (now - previous < COOLDOWN_MS) {
      const seconds = Math.ceil((COOLDOWN_MS - (now - previous)) / 1000);
      await interaction.reply({ content: "กรุณารออีก " + seconds + " วินาทีก่อนสร้างภาพครั้งถัดไปครับ", ephemeral: true });
      return true;
    }
    const currentUsage = guildUsage(interaction.guildId);
    const userCount = Number(currentUsage.users[interaction.user.id] || 0);
    if (userCount >= USER_DAILY_LIMIT || Number(currentUsage.total || 0) >= GUILD_DAILY_LIMIT) {
      await interaction.reply({
        content: userCount >= USER_DAILY_LIMIT
          ? "วันนี้คุณใช้โควตาสร้างภาพครบ " + USER_DAILY_LIMIT + " ครั้งแล้วครับ โควตาจะรีเซ็ตเที่ยงคืนเวลาไทย"
          : "วันนี้เซิร์ฟเวอร์ใช้โควตาสร้างภาพครบ " + GUILD_DAILY_LIMIT + " ครั้งแล้วครับ โควตาจะรีเซ็ตเที่ยงคืนเวลาไทย",
        ephemeral: true
      });
      return true;
    }

    await interaction.deferReply();
    lastRequest.set(key, now);
    let reserved = false;
    let acquired = false;
    let reservedUsage = null;
    let reservedUserCount = userCount;
    try {
      await acquire();
      acquired = true;
      reservedUsage = guildUsage(interaction.guildId);
      reservedUserCount = Number(reservedUsage.users[interaction.user.id] || 0);
      if (reservedUserCount >= USER_DAILY_LIMIT || Number(reservedUsage.total || 0) >= GUILD_DAILY_LIMIT) {
        throw Object.assign(new Error("โควตาสร้างภาพของคุณหรือเซิร์ฟเวอร์เต็มแล้วครับ"), { status: 429 });
      }
      const source = sourceAttachment ? await downloadSource(sourceAttachment) : null;
      reservedUsage.total = Number(reservedUsage.total || 0) + 1;
      reservedUsage.users[interaction.user.id] = reservedUserCount + 1;
      saveUsage(usage);
      reserved = true;
      const result = await callGemini(prompt, source);
      await interaction.editReply({
        content: "👑 **ARTHUR IMAGE CREATOR**\n" + (source ? "แก้ไขภาพต้นฉบับเรียบร้อยแล้วครับ" : "สร้างภาพใหม่เรียบร้อยแล้วครับ") +
          (result.note ? "\n" + result.note.slice(0, 500) : "") +
          "\n\n<@" + interaction.user.id + "> • ใช้โควตาวันนี้ " + (reservedUserCount + 1) + "/" + USER_DAILY_LIMIT,
        files: [{ attachment: result.buffer, name: result.filename }],
        allowedMentions: { users: [interaction.user.id] }
      });
    } catch (error) {
      if (reserved) {
        reservedUsage.total = Math.max(0, Number(reservedUsage.total || 0) - 1);
        reservedUsage.users[interaction.user.id] = Math.max(0, reservedUserCount);
        try { saveUsage(usage); } catch (saveError) { console.error("[ARTHUR IMAGE] คืนโควตาไม่สำเร็จ:", saveError.message); }
      }
      console.error("[ARTHUR IMAGE] request failed:", error.status || "", error.message);
      let notice = "Arthur สร้างภาพไม่สำเร็จชั่วคราวครับ กรุณาลองใหม่อีกครั้ง";
      if (error.status === 400) notice = error.message;
      else if (error.status === 401 || error.status === 403) notice = "API Key หรือสิทธิ์ Gemini ยังไม่ถูกต้อง กรุณาแจ้งแอดมินตรวจสอบครับ";
      else if (error.status === 429) notice = error.message || "ตอนนี้ Gemini ถึงขีดจำกัดการใช้งานแล้ว หรือคิวสร้างภาพเต็ม กรุณารอสักครู่ครับ";
      else if (error.status === 413) notice = error.message;
      else if (error.status === 422) notice = error.message;
      else if (error.name === "TimeoutError" || error.name === "AbortError") notice = "การสร้างภาพใช้เวลานานเกินไปครับ กรุณาลองใหม่อีกครั้ง";
      await interaction.editReply({ content: "🎨 **ARTHUR IMAGE CREATOR**\n" + notice }).catch(() => {});
    } finally {
      if (acquired) release();
    }
    return true;
  }

  function getStatus(guildId) {
    const current = guildUsage(String(guildId));
    return {
      model, userDailyLimit: USER_DAILY_LIMIT, guildDailyLimit: GUILD_DAILY_LIMIT,
      dailyUsage: Number(current.total || 0), remainingToday: Math.max(0, GUILD_DAILY_LIMIT - Number(current.total || 0)),
      active, queued: waiters.length
    };
  }

  return { handle, getStatus };
}

module.exports = { createArthurImage };
