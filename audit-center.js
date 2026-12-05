"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { EmbedBuilder, Events, PermissionFlagsBits, AuditLogEvent } = require("discord.js");
const CONFIG_PATH = path.join(process.cwd(), "on-king-audit-settings.json");
const AUDIT_KEYS = ["voiceJoinLeave","voiceMove","voiceStatus","voiceMedia","chat","channels","permissions"];

function readAll() {
  try {
    const value = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error.code !== "ENOENT") console.error("อ่าน Audit settings ไม่สำเร็จ:", error.message);
    return {};
  }
}
function getAuditSettings(guildId) {
  const saved = readAll()[String(guildId)] || {};
  const channels = {}, enabled = {};
  for (const key of AUDIT_KEYS) {
    channels[key] = typeof saved.channels?.[key] === "string" ? saved.channels[key] : "";
    enabled[key] = saved.enabled?.[key] !== false;
  }
  return { channels, enabled };
}
function saveAuditSettings(guildId, input) {
  const id = String(guildId || "");
  if (!/^\d{17,20}$/.test(id)) throw new Error("guildId ไม่ถูกต้อง");
  const channels = {}, enabled = {};
  for (const key of AUDIT_KEYS) {
    const value = input?.channels?.[key];
    channels[key] = value == null || value === "" ? "" : String(value);
    if (channels[key] && !/^\d{17,20}$/.test(channels[key])) throw new Error("รหัสห้อง " + key + " ไม่ถูกต้อง");
    enabled[key] = input?.enabled?.[key] !== false;
  }
  const all = readAll();
  all[id] = { channels, enabled, updatedAt: new Date().toISOString() };
  const temp = CONFIG_PATH + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(all, null, 2), "utf8");
  fs.renameSync(temp, CONFIG_PATH);
  return getAuditSettings(id);
}
function clip(value, max) {
  const text = String(value || "").trim();
  return !text ? "—" : text.length > max ? text.slice(0, max - 1) + "…" : text;
}
function createEmbed(title, description, user, color) {
  const embed = new EmbedBuilder().setColor(color || 0xD4AF37).setTitle(clip(title, 256)).setDescription(clip(description, 3900)).setTimestamp();
  if (user) {
    embed.setAuthor({ name: clip((user.tag || user.username || "Unknown") + " • " + (user.id || "unknown"), 240), iconURL: user.displayAvatarURL?.({ size: 128 }) || undefined });
    embed.addFields({ name: "Discord User ID", value: String(user.id || "ไม่ทราบ"), inline: true });
  }
  return embed;
}
function isAuditDestination(guild, channelId) {
  return Object.values(getAuditSettings(guild.id).channels).includes(String(channelId));
}
async function sendLog(guild, key, embed) {
  try {
    const settings = getAuditSettings(guild.id);
    if (!settings.enabled[key] || !settings.channels[key]) return;
    const channel = guild.channels.cache.get(settings.channels[key]) || await guild.channels.fetch(settings.channels[key]).catch(() => null);
    if (!channel?.isTextBased?.() || typeof channel.send !== "function") return;
    const me = guild.members.me;
    const perms = me && channel.permissionsFor(me);
    if (!perms || !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return;
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) { console.error("Audit Center ส่งบันทึกไม่สำเร็จ:", error.message); }
}
function attachAuditCenter(client) {
  client.on(Events.VoiceStateUpdate, async (before, after) => {
    const guild = after.guild || before.guild;
    if (!guild || after.id === client.user?.id) return;
    const member = after.member || before.member || await guild.members.fetch(after.id).catch(() => null);
    const user = member?.user;
    const from = before.channel?.name || before.channelId || "—";
    const to = after.channel?.name || after.channelId || "—";
    if (!before.channelId && after.channelId) await sendLog(guild,"voiceJoinLeave",createEmbed("🔊 เข้าห้องเสียง","ห้อง: " + to,user,0x2ECC71));
    else if (before.channelId && !after.channelId) await sendLog(guild,"voiceJoinLeave",createEmbed("🔇 ออกจากห้องเสียง","ห้อง: " + from,user,0xE67E22));
    else if (before.channelId && after.channelId && before.channelId !== after.channelId) await sendLog(guild,"voiceMove",createEmbed("↔️ ย้ายห้องเสียง","จาก: " + from + "\nไปยัง: " + to + "\nผู้ย้าย: ไม่สามารถยืนยันจาก Voice State เพียงอย่างเดียว",user,0x3498DB));
    const status = [];
    for (const pair of [["selfMute","ปิดไมค์เอง"],["selfDeaf","ปิดหูฟังเอง"],["serverMute","ถูกปิดไมค์โดยเซิร์ฟเวอร์"],["serverDeaf","ถูกปิดหูฟังโดยเซิร์ฟเวอร์"]]) if (before[pair[0]] !== after[pair[0]]) status.push(pair[1] + ": " + (after[pair[0]] ? "เปิด" : "ปิด"));
    if (status.length) await sendLog(guild,"voiceStatus",createEmbed("🎙️ เปลี่ยนสถานะเสียง",status.join("\n") + "\nห้อง: " + (to !== "—" ? to : from),user));
    const media = [];
    if (before.selfVideo !== after.selfVideo) media.push("กล้อง: " + (after.selfVideo ? "เปิด" : "ปิด"));
    if (before.streaming !== after.streaming) media.push("แชร์หน้าจอ: " + (after.streaming ? "เริ่ม" : "หยุด"));
    if (media.length) await sendLog(guild,"voiceMedia",createEmbed("📹 กล้อง / แชร์หน้าจอ",media.join("\n") + "\nห้อง: " + (to !== "—" ? to : from),user));
  });
  client.on(Events.MessageCreate, async message => {
    if (!message.guild || message.author?.bot || isAuditDestination(message.guild,message.channelId)) return;
    const files = [...message.attachments.values()].map(file => file.url).join("\n");
    const content = [message.content,files ? "ไฟล์แนบ:\n" + files : ""].filter(Boolean).join("\n\n");
    await sendLog(message.guild,"chat",createEmbed("💬 ส่งข้อความ","ห้อง: " + message.channel + "\nข้อความ:\n" + clip(content || "[ไม่มีข้อความหรือเป็นไฟล์แนบ]",2800) + "\n" + message.url,message.author));
  });
  client.on(Events.MessageUpdate, async (before, after) => {
    if (!after.guild || after.author?.bot || isAuditDestination(after.guild,after.channelId)) return;
    const oldMsg = before.partial ? await before.fetch().catch(() => null) : before;
    const newMsg = after.partial ? await after.fetch().catch(() => null) : after;
    if (!newMsg) return;
    const oldText = oldMsg?.content || "[ไม่พบเนื้อหาเดิมในแคช]";
    const newText = newMsg.content || "[ข้อความว่าง / แก้ไขไฟล์แนบ]";
    if (oldText === newText) return;
    await sendLog(after.guild,"chat",createEmbed("✏️ แก้ไขข้อความ","ห้อง: " + after.channel + "\nก่อนแก้:\n" + clip(oldText,1300) + "\nหลังแก้:\n" + clip(newText,1300) + "\n" + after.url,after.author));
  });
  client.on(Events.MessageDelete, async message => {
    if (!message.guild || message.author?.bot || isAuditDestination(message.guild,message.channelId)) return;
    const files = [...(message.attachments?.values?.() || [])].map(file => file.url).join("\n");
    await sendLog(message.guild,"chat",createEmbed("🗑️ ลบข้อความ","ห้อง: <#" + message.channelId + ">\nเนื้อหา: " + clip(message.content || "[ไม่พบเนื้อหาในแคช]",2400) + (files ? "\nไฟล์แนบ:\n" + clip(files,700) : "") + "\nผู้ลบ: ไม่สามารถยืนยันได้จาก Message Delete event",message.author));
  });
  client.on(Events.ChannelCreate, channel => { if (channel.guild) return sendLog(channel.guild,"channels",createEmbed("➕ สร้างห้อง","ชื่อ: " + channel.name + "\nประเภท: " + channel.type + "\nผู้สร้าง: ไม่ทราบจาก Gateway event",null)); });
  client.on(Events.ChannelDelete, channel => { if (channel.guild) return sendLog(channel.guild,"channels",createEmbed("➖ ลบห้อง","ชื่อเดิม: " + channel.name + "\nประเภท: " + channel.type + "\nChannel ID: " + channel.id + "\nผู้ลบ: ไม่ทราบจาก Gateway event",null,0xE74C3C)); });
  client.on(Events.ChannelUpdate, (before, after) => {
    if (!after.guild) return;
    const changes = [];
    if (before.name !== after.name) changes.push("ชื่อ: " + before.name + " → " + after.name);
    if (before.parentId !== after.parentId) changes.push("หมวดหมู่: " + (before.parentId || "ไม่มี") + " → " + (after.parentId || "ไม่มี"));
    if (before.topic !== after.topic) changes.push("มีการเปลี่ยนคำอธิบายห้อง");
    if (changes.length) return sendLog(after.guild,"channels",createEmbed("⚙️ แก้ไขห้อง",changes.join("\n") + "\nผู้แก้ไข: ไม่ทราบจาก Gateway event",null));
  });
  client.on(Events.GuildAuditLogEntryCreate, async (entry, guild) => {
    if (!guild || !entry.executor) return;
    const actor = entry.executor;
    const target = entry.target;
    const targetText = target ? (target.tag || target.username || target.name || target.id || String(target)) : "ไม่ทราบเป้าหมาย";
    if ([AuditLogEvent.MemberMove, AuditLogEvent.MemberDisconnect].includes(entry.action)) {
      await sendLog(guild,"voiceMove",createEmbed("🛡️ ผู้ดูแลจัดการสมาชิกในห้องเสียง","ผู้ถูกกระทำ: " + targetText + "\\nรายละเอียด: " + (entry.reason || "ไม่มีเหตุผลระบุใน Audit Log"),actor,0x3498DB));
    } else if ([AuditLogEvent.MemberRoleUpdate, AuditLogEvent.RoleCreate, AuditLogEvent.RoleDelete, AuditLogEvent.RoleUpdate, AuditLogEvent.MemberUpdate].includes(entry.action)) {
      await sendLog(guild,"permissions",createEmbed("🛡️ ผู้ดูแลเปลี่ยนแปลงสมาชิก / ยศ","เป้าหมาย: " + targetText + "\\nรายละเอียด: " + (entry.reason || "ดูรายละเอียดเพิ่มเติมใน Discord Audit Log"),actor));
    } else if ([AuditLogEvent.ChannelCreate, AuditLogEvent.ChannelDelete, AuditLogEvent.ChannelUpdate, AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete].includes(entry.action)) {
      await sendLog(guild,"channels",createEmbed("⚙️ ผู้ดูแลจัดการห้อง","เป้าหมาย: " + targetText + "\\nรายละเอียด: " + (entry.reason || "ดูรายละเอียดเพิ่มเติมใน Discord Audit Log"),actor));
    }
  });
  client.on(Events.GuildMemberUpdate, (before, after) => {
    const added = after.roles.cache.filter(role => !before.roles.cache.has(role.id)).map(role => role.name);
    const removed = before.roles.cache.filter(role => !after.roles.cache.has(role.id)).map(role => role.name);
    const changes = [];
    if (added.length) changes.push("เพิ่มยศ: " + added.join(", "));
    if (removed.length) changes.push("ถอดยศ: " + removed.join(", "));
    if (before.nickname !== after.nickname) changes.push("ชื่อเล่น: " + (before.nickname || before.user.username) + " → " + (after.nickname || after.user.username));
    if (changes.length) return sendLog(after.guild,"permissions",createEmbed("🛡️ เปลี่ยนยศ / โปรไฟล์สมาชิก",changes.join("\n") + "\nผู้ดำเนินการ: ไม่ทราบจาก Gateway event",after.user));
  });
}
module.exports = { attachAuditCenter, getAuditSettings, saveAuditSettings, AUDIT_KEYS };
