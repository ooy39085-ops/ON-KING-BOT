"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { PermissionFlagsBits } = require("discord.js");

const CONFIG_PATH = path.join(process.cwd(), "on-king-arthur-security.json");
const SHORTENERS = new Set(["bit.ly", "tinyurl.com", "t.co", "is.gd", "cutt.ly", "rb.gy", "rebrand.ly", "shorturl.at", "ow.ly", "buff.ly", "lnkd.in"]);
const SUSPICIOUS_TLDS = new Set(["zip", "mov", "click", "top", "work", "country", "gq", "tk", "ml", "cf"]);
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>{}]+/gi;
const REPORT_COOLDOWN_MS = 60_000;
const lastReportAt = new Map();

function readConfig() {
  try {
    const value = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ARTHUR SECURITY] อ่าน config ไม่สำเร็จ:", error.message);
    return {};
  }
}
function writeConfig(config) {
  const temp = CONFIG_PATH + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, CONFIG_PATH);
}
function inspectUrl(raw) {
  const original = String(raw || "").replace(/[),.!?;:'"\]]+$/g, "").slice(0, 2048);
  let parsed;
  try { parsed = new URL(/^www\./i.test(original) ? "https://" + original : original); }
  catch { return { url: original.slice(0, 180), verdict: "unverified", reasons: ["รูปแบบ URL ไม่ถูกต้องหรือไม่สมบูรณ์"] }; }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const reasons = [];
  if (!["http:", "https:"].includes(parsed.protocol)) reasons.push("ใช้โปรโตคอลที่ไม่ใช่ HTTP/HTTPS");
  if (parsed.protocol === "http:") reasons.push("ไม่ได้เข้ารหัสด้วย HTTPS");
  if (parsed.username || parsed.password) reasons.push("มีข้อมูลผู้ใช้ฝังอยู่ใน URL ซึ่งอาจใช้หลอกให้เข้าใจผิด");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || /^\[[0-9a-f:]+\]$/i.test(host)) reasons.push("ใช้ IP address โดยตรงแทนชื่อโดเมน");
  if (host.split(".").some(part => part.startsWith("xn--"))) reasons.push("พบโดเมนรูปแบบ Punycode ควรตรวจสอบชื่อโดเมนจริง");
  if (SHORTENERS.has(host)) reasons.push("เป็นบริการย่อลิงก์ จึงยังไม่เห็นปลายทางจริง");
  if (SUSPICIOUS_TLDS.has(host.split(".").pop())) reasons.push("ใช้นามสกุลโดเมนที่ควรตรวจสอบเพิ่มเติม");
  if (host.length > 90 || host.split(".").some(part => part.length > 45)) reasons.push("ชื่อโดเมนยาวหรือซับซ้อนผิดปกติ");
  return {
    url: (parsed.origin + (parsed.pathname || "/")).slice(0, 180),
    host,
    verdict: reasons.length ? "review" : "unverified",
    reasons: reasons.length ? reasons : ["ยังไม่ได้ตรวจสอบชื่อเสียงโดเมนหรือปลายทางจากฐานข้อมูลภายนอก"],
    checkedAt: new Date().toISOString()
  };
}
function extractLinks(text) {
  return [...new Set(String(text || "").match(URL_PATTERN) || [])].slice(0, 5).map(inspectUrl);
}
function getGuildConfig(guildId) {
  const all = readConfig();
  const item = all[String(guildId)] || {};
  return { reportChannelId: typeof item.reportChannelId === "string" ? item.reportChannelId : "", enabled: item.enabled !== false };
}
function setReportChannel(guildId, channelId) {
  if (!/^\d{15,25}$/.test(String(guildId || ""))) throw new Error("guildId ไม่ถูกต้อง");
  if (channelId && !/^\d{15,25}$/.test(String(channelId))) throw new Error("channelId ไม่ถูกต้อง");
  const all = readConfig();
  all[guildId] = { ...(all[guildId] || {}), reportChannelId: channelId || "", enabled: true, updatedAt: new Date().toISOString() };
  writeConfig(all);
  return getGuildConfig(guildId);
}
function isPrivateReportChannel(channel, guild, botUserId) {
  if (!channel || !guild || !channel.isTextBased?.() || typeof channel.send !== "function" ||
      typeof channel.permissionsFor !== "function") return false;

  const everyoneCanView = channel.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel);
  if (everyoneCanView !== false) return false;

  const unsafeRoleAccess = [...(channel.permissionOverwrites?.cache?.values() || [])].some(overwrite => {
    if (overwrite.type !== 0 || overwrite.id === guild.roles.everyone.id ||
        !overwrite.allow?.has(PermissionFlagsBits.ViewChannel)) return false;
    const role = guild.roles.cache.get(overwrite.id);
    return !role || (!role.permissions.has(PermissionFlagsBits.Administrator) &&
      !role.permissions.has(PermissionFlagsBits.ManageGuild));
  });
  if (unsafeRoleAccess) return false;

  const unsafeMemberAccess = [...(channel.permissionOverwrites?.cache?.values() || [])].some(overwrite =>
    overwrite.type === 1 && overwrite.id !== botUserId && overwrite.id !== guild.ownerId &&
    overwrite.allow?.has(PermissionFlagsBits.ViewChannel)
  );
  if (unsafeMemberAccess) return false;

  const botMember = guild.members.me;
  return Boolean(botMember && channel.permissionsFor(botMember)?.has([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages
  ]));
}

async function sendLinkReport(message, results) {
  const config = getGuildConfig(message.guild.id);
  if (!config.enabled || !config.reportChannelId) return false;
  const channel = await message.guild.channels.fetch(config.reportChannelId).catch(() => null);
  if (!isPrivateReportChannel(channel, message.guild, message.client?.user?.id)) return false;
  const lines = results.map((item, index) => {
    const label = item.verdict === "review" ? "ควรตรวจสอบ" : "ยังยืนยันความปลอดภัยไม่ได้";
    return (index + 1) + ". " + label + "\nลิงก์: " + item.url + "\nเหตุผล: " + item.reasons.join(" • ");
  });
  const content = [
    "🔎 ARTHUR AI SECURITY • LINK REPORT",
    "เซิร์ฟเวอร์: " + message.guild.name,
    "ห้องที่พบ: #" + (message.channel?.name || "unknown"),
    "ผู้ส่ง: " + message.author.tag + " (" + message.author.id + ")",
    ...lines,
    "หมายเหตุ: เป็นการคัดกรองเบื้องต้น ไม่ใช่การรับรองว่าลิงก์ปลอดภัย และไม่มีการลบข้อความหรือดำเนินการกับสมาชิก"
  ].join("\n").slice(0, 1900);
  await channel.send({ content, allowedMentions: { parse: [] } });
  return true;
}
function buildGuildReport(guild) {
  const permissions = guild.members.me?.permissions;
  const checks = [
    { key: "viewAuditLog", label: "View Audit Log", ok: Boolean(permissions?.has(PermissionFlagsBits.ViewAuditLog)), impact: "ใช้ตรวจสอบเหตุการณ์การเปลี่ยนแปลงสำคัญของเซิร์ฟเวอร์" },
    { key: "manageMessages", label: "Manage Messages", ok: Boolean(permissions?.has(PermissionFlagsBits.ManageMessages)), impact: "จำเป็นหากภายหลังเปิดใช้การลบข้อความโดย Firewall" },
    { key: "moderateMembers", label: "Moderate Members", ok: Boolean(permissions?.has(PermissionFlagsBits.ModerateMembers)), impact: "จำเป็นหากภายหลังเปิดใช้การ Timeout โดย Firewall" },
    { key: "sendMessages", label: "Send Messages", ok: Boolean(permissions?.has(PermissionFlagsBits.SendMessages)), impact: "จำเป็นสำหรับการส่งรายงานในห้องแจ้งเตือน" },
    { key: "embedLinks", label: "Embed Links", ok: Boolean(permissions?.has(PermissionFlagsBits.EmbedLinks)), impact: "ช่วยให้รายงานแสดงผลได้ครบถ้วน" }
  ];
  const missing = checks.filter(item => !item.ok);
  const config = getGuildConfig(guild.id);
  const reportChannel = config.reportChannelId ? guild.channels.cache.get(config.reportChannelId) : null;
  const channelConfigured = Boolean(reportChannel && reportChannel.isTextBased());
  const findings = [];
  if (missing.length) findings.push({ severity: "warning", title: "สิทธิ์บอทยังไม่ครบ", detail: missing.map(item => item.label).join(", "), recommendation: "ตรวจสอบและให้เฉพาะสิทธิ์ที่จำเป็นกับ ON KING BOT" });
  if (!channelConfigured) findings.push({ severity: "warning", title: "ยังไม่ได้ตั้งค่าห้องรายงาน Arthur Security", detail: "ไม่พบห้องรายงานที่ใช้งานได้", recommendation: "เลือกห้องส่วนตัวสำหรับ Admin แล้วกำหนดเป็นห้องรายงาน" });
  if (!findings.length) findings.push({ severity: "info", title: "ไม่พบปัญหาจากรายการตรวจสอบพื้นฐาน", detail: "ผลนี้ครอบคลุมเฉพาะสิทธิ์บอทและห้องรายงานที่ตรวจได้", recommendation: "ตรวจสอบ Role, Channel Overrides และ Audit Log ด้วยตนเองเป็นระยะ" });
  return {
    guildId: guild.id, guildName: guild.name, checkedAt: new Date().toISOString(),
    status: findings.some(item => item.severity === "warning") ? "needs_attention" : "baseline_ok",
    scope: "ตรวจเฉพาะสิทธิ์บอทและการตั้งค่าห้องรายงาน ไม่ใช่การสแกนช่องโหว่ทั้งหมด",
    checks, reportChannel: channelConfigured ? { id: reportChannel.id, name: reportChannel.name } : null,
    findings,
    recommendations: [
      "เปิดใช้ 2FA สำหรับผู้ดูแลเซิร์ฟเวอร์",
      "จำกัด Administrator ให้เฉพาะบัญชีที่จำเป็น",
      "ตรวจสอบสิทธิ์ Manage Roles, Manage Channels และ Webhook เป็นประจำ",
      "เก็บห้อง Security Logs ให้เข้าถึงได้เฉพาะทีมดูแลที่ได้รับอนุญาต"
    ]
  };
}
function createArthurSecurity(client) {
  return {
    inspectMessage(message) {
      if (!message?.guild || !message.author || message.author.bot || message.webhookId) return [];
      const links = extractLinks(message.content);
      if (links.length) {
        const key = message.guild.id + ":" + message.author.id;
        const now = Date.now();
        const previous = lastReportAt.get(key) || 0;
        if (now - previous >= REPORT_COOLDOWN_MS) {
          lastReportAt.set(key, now);
          if (lastReportAt.size > 5000) {
            for (const [entry, timestamp] of lastReportAt) if (now - timestamp > REPORT_COOLDOWN_MS * 4) lastReportAt.delete(entry);
            if (lastReportAt.size > 5000) lastReportAt.clear();
          }
          sendLinkReport(message, links).catch(error => console.error("[ARTHUR SECURITY] ส่งรายงานลิงก์ไม่สำเร็จ:", error.message));
        }
      }
      return links;
    },
    getGuildReport(guildId) {
      const guild = client.guilds.cache.get(String(guildId));
      if (!guild) throw new Error("ไม่พบเซิร์ฟเวอร์หรือบอทยังไม่ได้เข้าร่วม");
      return buildGuildReport(guild);
    },
    getConfig: getGuildConfig,
    setReportChannel
  };
}
module.exports = { createArthurSecurity, inspectUrl, extractLinks, buildGuildReport, isPrivateReportChannel, REPORT_COOLDOWN_MS };
