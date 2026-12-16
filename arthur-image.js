"use strict";

const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const { SlashCommandBuilder } = require("discord.js");

const USAGE_PATH = path.join(process.cwd(), "on-king-arthur-image-usage.json");
const MODEL_PATH = "@cf/black-forest-labs/flux-2-klein-4b";
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const USER_DAILY_LIMIT = 3;
const GUILD_DAILY_LIMIT = 30;
const COOLDOWN_MS = 45000;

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
  const accountId = String(options.accountId || process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const token = String(options.token || process.env.CLOUDFLARE_API_TOKEN || "").trim();
  const freePlanConfirmed =
    String(options.freePlanConfirmed || process.env.ARTHUR_CLOUDFLARE_FREE_PLAN_CONFIRMED || "").trim().toUpperCase() === "YES";
  const enabled = Boolean(accountId && token && freePlanConfirmed);
  const usage = readUsage();
  const lastRequest = new Map();
  let active = 0;

  function getGuildUsage(guildId) {
    const today = todayThailand();
    if (!usage[guildId] || usage[guildId].date !== today) {
      usage[guildId] = { date: today, total: 0, users: {} };
    }
    if (!usage[guildId].users || typeof usage[guildId].users !== "object") usage[guildId].users = {};
    return usage[guildId];
  }

  async function downloadSource(attachment) {
    if (!attachment || !/^image\/(png|jpeg|jpg|webp)$/i.test(String(attachment.contentType || ""))) {
      throw Object.assign(new Error("กรุณาแนบรูปภาพ PNG, JPG หรือ WEBP ครับ"), { status: 400 });
    }
    if (Number(attachment.size || 0) > MAX_INPUT_BYTES) {
      throw Object.assign(new Error("รูปต้นฉบับต้องมีขนาดไม่เกิน 8 MB ครับ"), { status: 413 });
    }
    const response = await fetch(attachment.url, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error("ดาวน์โหลดรูปต้นฉบับจาก Discord ไม่สำเร็จ");
    const original = Buffer.from(await response.arrayBuffer());
    if (!original.length || original.length > MAX_INPUT_BYTES) {
      throw Object.assign(new Error("รูปต้นฉบับว่างเปล่าหรือมีขนาดเกิน 8 MB ครับ"), { status: 413 });
    }
    return sharp(original)
      .rotate()
      .resize(511, 511, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();
  }

  async function callCloudflare(prompt, source) {
    const form = new FormData();
    form.append("prompt", prompt);
    if (source) {
      form.append("input_image_0", new Blob([source], { type: "image/jpeg" }), "reference.jpg");
    }
    const endpoint =
      "https://api.cloudflare.com/client/v4/accounts/" +
      encodeURIComponent(accountId) +
      "/ai/run/@cf/black-forest-labs/flux-2-klein-4b";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Authorization": "Bearer " + token },
      body: form,
      signal: AbortSignal.timeout(120000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.success === false) {
      const error = new Error(payload?.errors?.[0]?.message || "Cloudflare Workers AI returned " + response.status);
      error.status = response.status || 502;
      throw error;
    }
    const base64 = payload?.result?.image || payload?.result?.data || payload?.image;
    if (typeof base64 !== "string" || !base64) {
      throw Object.assign(new Error("โมเดลยังไม่ส่งไฟล์ภาพกลับมา กรุณาลองอีกครั้งครับ"), { status: 502 });
    }
    const buffer = Buffer.from(base64, "base64");
    if (!buffer.length || buffer.length > MAX_OUTPUT_BYTES) {
      throw Object.assign(new Error("ไฟล์ภาพมีขนาดเกินข้อจำกัด Discord ครับ"), { status: 413 });
    }
    return buffer;
  }

  async function handle(interaction) {
    if (!interaction.isChatInputCommand?.() || !["imagine", "imagine-edit"].includes(interaction.commandName)) return false;
    if (!interaction.inGuild()) {
      await interaction.reply({ content: "Arthur Image Creator ใช้งานได้ภายในเซิร์ฟเวอร์ Discord เท่านั้นครับ", ephemeral: true });
      return true;
    }
    if (!enabled) {
      await interaction.reply({
        content: "🎨 **ARTHUR IMAGE CREATOR**\nขออภัยครับ ระบบสร้างภาพของ ARTHUR ยังอยู่ในช่วงทดลอง จึงยังไม่สามารถสร้างหรือแก้ไขภาพได้ในขณะนี้ครับ",
        ephemeral: true
      });
      return true;
    }

    const prompt = String(interaction.options.getString("prompt", true) || "").trim();
    if (prompt.length < 3 || prompt.length > 1200) {
      await interaction.reply({ content: "คำอธิบายภาพต้องมี 3–1,200 ตัวอักษรครับ", ephemeral: true });
      return true;
    }
    const attachment = interaction.commandName === "imagine-edit"
      ? interaction.options.getAttachment("image", true)
      : null;
    const key = interaction.guildId + ":" + interaction.user.id;
    const previous = lastRequest.get(key) || 0;
    const waitMs = COOLDOWN_MS - (Date.now() - previous);
    if (waitMs > 0) {
      await interaction.reply({
        content: "กรุณารออีก " + Math.ceil(waitMs / 1000) + " วินาทีก่อนสร้างภาพครั้งถัดไปครับ",
        ephemeral: true
      });
      return true;
    }

    await interaction.deferReply();
    lastRequest.set(key, Date.now());
    if (active >= 2) {
      await interaction.editReply({ content: "ตอนนี้มีสมาชิกกำลังสร้างภาพอยู่ 2 งาน กรุณารอสักครู่ครับ" });
      return true;
    }
    active += 1;
    let reservation = null;
    try {
      // Re-check and reserve synchronously after deferReply to avoid concurrent quota races.
      const current = getGuildUsage(interaction.guildId);
      const userCount = Number(current.users[interaction.user.id] || 0);
      if (userCount >= USER_DAILY_LIMIT || Number(current.total || 0) >= GUILD_DAILY_LIMIT) {
        const notice = userCount >= USER_DAILY_LIMIT
          ? "วันนี้คุณใช้โควตาสร้างภาพครบ " + USER_DAILY_LIMIT + " ครั้งแล้วครับ โควตารีเซ็ตเที่ยงคืนเวลาไทย"
          : "วันนี้เซิร์ฟเวอร์ใช้โควตาสร้างภาพครบ " + GUILD_DAILY_LIMIT + " ครั้งแล้วครับ โควตารีเซ็ตเที่ยงคืนเวลาไทย";
        await interaction.editReply({ content: notice });
        return true;
      }
      current.total = Number(current.total || 0) + 1;
      current.users[interaction.user.id] = userCount + 1;
      saveUsage(usage);
      reservation = { current, userCount };
      const source = attachment ? await downloadSource(attachment) : null;
      const buffer = await callCloudflare(prompt, source);
      await interaction.editReply({
        content: "👑 **ARTHUR IMAGE CREATOR**\n" +
          (source ? "แก้ไขภาพเรียบร้อยแล้วครับ" : "สร้างภาพใหม่เรียบร้อยแล้วครับ") +
          "\nสมาชิกใช้โควตาวันนี้ " + (userCount + 1) + "/" + USER_DAILY_LIMIT +
          " • เซิร์ฟเวอร์ " + current.total + "/" + GUILD_DAILY_LIMIT,
        files: [{ attachment: buffer, name: "arthur-image.png" }]
      });
    } catch (error) {
      if (reservation) {
        reservation.current.total = Math.max(0, Number(reservation.current.total || 0) - 1);
        reservation.current.users[interaction.user.id] = Math.max(0, reservation.userCount);
        try { saveUsage(usage); }
        catch (saveError) { console.error("[ARTHUR IMAGE] คืนโควตาไม่สำเร็จ:", saveError.message); }
      }
      console.error("[ARTHUR IMAGE] request failed:", error.status || "", error.message);
      let notice = "ระบบสร้างภาพฟรีไม่พร้อมใช้งานชั่วคราวครับ";
      if (error.status === 429) notice = "โควตาสร้างภาพฟรีของ Cloudflare เต็มแล้วครับ กรุณารอรอบถัดไป";
      else if (error.status === 401 || error.status === 403) notice = "ระบบสร้างภาพยังไม่ได้รับอนุญาตให้ใช้งานในแผนฟรีครับ";
      else if (error.status === 400) notice = error.message;
      else if (error.status === 413) notice = error.message;
      await interaction.editReply({ content: "🎨 **ARTHUR IMAGE CREATOR**\n" + notice }).catch(() => {});
    } finally {
      active = Math.max(0, active - 1);
    }
    return true;
  }

  const commands = [
    new SlashCommandBuilder()
      .setName("imagine")
      .setDescription("ให้ ARTHUR สร้างภาพจากคำอธิบาย")
      .addStringOption(option => option.setName("prompt").setDescription("อธิบายภาพที่ต้องการสร้าง").setRequired(true).setMaxLength(1200))
      .toJSON(),
    new SlashCommandBuilder()
      .setName("imagine-edit")
      .setDescription("ให้ ARTHUR แก้ไขภาพที่แนบมา")
      .addAttachmentOption(option => option.setName("image").setDescription("เลือกรูปภาพต้นฉบับ").setRequired(true))
      .addStringOption(option => option.setName("prompt").setDescription("อธิบายสิ่งที่ต้องการแก้ไข").setRequired(true).setMaxLength(1200))
      .toJSON()
  ];

  return {
    commands,
    handle,
    getStatus() {
      return {
        enabled,
        freeOnly: true,
        model: MODEL_PATH,
        userDailyLimit: USER_DAILY_LIMIT,
        guildDailyLimit: GUILD_DAILY_LIMIT,
        active
      };
    }
  };
}

module.exports = { createArthurImage };
