"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { AuditLogEvent } = require("discord.js");

const CONFIG_FILE = path.join(process.cwd(), "onking-admin-logs.json");
const ACTIVITY_FILE = path.join(process.cwd(), "onking-member-activity.json");
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_ACTIVITY_RECORDS = 100000;

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ON KING ADMIN LOGS] อ่านไฟล์ไม่สำเร็จ:", error.message);
    return {};
  }
}
function writeJson(file, data) {
  const temp = file + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, file);
}
function getConfig(guildId) {
  const value = readJson(CONFIG_FILE)[String(guildId)] || {};
  return {
    enabled: value.enabled !== false,
    voiceChannelId: typeof value.voiceChannelId === "string" ? value.voiceChannelId : "",
    messageChannelId: typeof value.messageChannelId === "string" ? value.messageChannelId : ""
  };
}
function setConfig(guildId, patch) {
  const id = String(guildId || "");
  if (!/^\d{15,25}$/.test(id)) throw new Error("Invalid Discord guild ID");
  const all = readJson(CONFIG_FILE);
  const previous = getConfig(id);
  const next = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : previous.enabled,
    voiceChannelId: patch.voiceChannelId === undefined ? previous.voiceChannelId : String(patch.voiceChannelId || ""),
    messageChannelId: patch.messageChannelId === undefined ? previous.messageChannelId : String(patch.messageChannelId || "")
  };
  for (const key of ["voiceChannelId", "messageChannelId"]) {
    if (next[key] && !/^\d{15,25}$/.test(next[key])) throw new Error("Invalid log channel ID");
  }
  all[id] = next;
  writeJson(CONFIG_FILE, all);
  return getConfig(id);
}

function formatThaiTime(value) {
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    dateStyle: "short",
    timeStyle: "medium",
    hour12: false
  }).format(new Date(value));
}

function createAdminLogs(client) {
  function pruneActivity(store, now = Date.now()) {
    const cutoff = now - RETENTION_MS;
    store.records = (Array.isArray(store.records) ? store.records : [])
      .filter(item => item && Number.isFinite(Number(item.timestamp)) && Number(item.timestamp) >= cutoff)
      .slice(-MAX_ACTIVITY_RECORDS);
  }

  function recordActivity(guildId, entry) {
    const store = readJson(ACTIVITY_FILE);
    if (!Array.isArray(store.records)) store.records = [];
    const timestamp = Number(entry.timestamp) || Date.now();
    store.records.push({
      guildId: String(guildId),
      userId: String(entry.userId || ""),
      username: String(entry.username || "ไม่ทราบชื่อ").slice(0, 100),
      action: String(entry.action || "กิจกรรม").slice(0, 100),
      channelId: String(entry.channelId || ""),
      actorId: String(entry.actorId || ""),
      actorName: String(entry.actorName || "").slice(0, 100),
      timestamp,
      details: String(entry.details || "").slice(0, 300)
    });
    pruneActivity(store);
    writeJson(ACTIVITY_FILE, store);
  }

  function getRecentActivity(guildId, userId, limit = 10) {
    const store = readJson(ACTIVITY_FILE);
    pruneActivity(store);
    writeJson(ACTIVITY_FILE, store);
    return store.records
      .filter(item => item.guildId === String(guildId) && item.userId === String(userId))
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, Math.max(1, Math.min(20, Number(limit) || 10)));
  }

  async function send(guild, kind, content) {
    const config = getConfig(guild.id);
    if (!config.enabled) return false;
    // voiceChannelId is the existing member-history room; messageChannelId is the admin-activity room.
    const channelId = kind === "admin" ? config.messageChannelId : config.voiceChannelId;
    if (!channelId) return false;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || ![0, 5].includes(channel.type) || typeof channel.send !== "function") return false;
    const everyoneCanView = channel.permissionsFor(guild.roles.everyone)?.has("ViewChannel");
    const unsafeRoleAccess = [...(channel.permissionOverwrites?.cache?.values() || [])].some(overwrite => {
      if (overwrite.type !== 0 || overwrite.id === guild.roles.everyone.id || !overwrite.allow.has("ViewChannel")) return false;
      const role = guild.roles.cache.get(overwrite.id);
      return !role || (!role.permissions.has("Administrator") && !role.permissions.has("ManageGuild"));
    });
    const unsafeMemberAccess = [...(channel.permissionOverwrites?.cache?.values() || [])].some(overwrite =>
      overwrite.type === 1 && overwrite.id !== client.user?.id && overwrite.id !== guild.ownerId && overwrite.allow.has("ViewChannel")
    );
    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (everyoneCanView !== false || unsafeRoleAccess || unsafeMemberAccess ||
        !botMember || !channel.permissionsFor(botMember)?.has(["ViewChannel", "SendMessages"])) {
      console.warn("[ON KING ADMIN LOGS] งดส่ง Log เพราะห้องไม่เป็นส่วนตัวหรือบอทไม่มีสิทธิ์:", guild.id, channelId);
      return false;
    }
    await channel.send({ content: String(content).slice(0, 1900), allowedMentions: { parse: [] } });
    return true;
  }

  async function findExecutor(guild, type, targetId, channelId) {
    try {
      const logs = await guild.fetchAuditLogs({ type, limit: 6 });
      const now = Date.now();
      const entry = [...logs.entries.values()].find(item => {
        if (String(item.targetId || item.target?.id || "") !== String(targetId)) return false;
        const age = now - Number(item.createdTimestamp || 0);
        if (!Number.isFinite(age) || age < 0 || age > 12000) return false;
        if (channelId && String(item.extra?.channel?.id || "") !== String(channelId)) return false;
        return true;
      });
      return entry?.executor || null;
    } catch {
      return null;
    }
  }

  async function onMessageCreate(message) {
    if (!message?.guild || !message.author || message.author.bot || message.webhookId) return;
    recordActivity(message.guild.id, {
      userId: message.author.id,
      username: message.member?.displayName || message.author.tag || message.author.username,
      action: "ส่งข้อความ",
      channelId: message.channelId
    });
  }

  async function onMemberJoin(member) {
    if (!member?.guild || !member.user || member.user.bot) return;
    const timestamp = Date.now();
    const username = member.displayName || member.user.tag || member.user.username;
    recordActivity(member.guild.id, {
      userId: member.id, username, action: "เข้าร่วมเซิร์ฟเวอร์", timestamp
    });
    await send(member.guild, "voice", [
      "🟢 **ON KING MEMBER HISTORY**",
      "สมาชิก: <@" + member.id + "> (" + username + ")",
      "เหตุการณ์: เข้าร่วมเซิร์ฟเวอร์",
      "เวลา: " + formatThaiTime(timestamp)
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Join log failed:", error.message));
  }

  async function onMemberLeave(member) {
    if (!member?.guild || !member.user || member.user.bot) return;
    const timestamp = Date.now();
    const username = member.displayName || member.user.tag || member.user.username;
    recordActivity(member.guild.id, {
      userId: member.id, username, action: "ออกจากเซิร์ฟเวอร์", timestamp
    });
    await send(member.guild, "voice", [
      "🔴 **ON KING MEMBER HISTORY**",
      "สมาชิก: <@" + member.id + "> (" + username + ")",
      "เหตุการณ์: ออกจากเซิร์ฟเวอร์",
      "เวลา: " + formatThaiTime(timestamp)
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Leave log failed:", error.message));
  }

  async function onVoiceStateUpdate(oldState, newState) {
    const member = newState.member || oldState.member;
    const guild = newState.guild || oldState.guild || member?.guild;
    if (!guild || !member || member.user?.bot) return;

    const events = [];
    if (oldState.channelId !== newState.channelId) {
      let action;
      if (!oldState.channelId && newState.channelId) action = "เข้าห้องเสียง";
      else if (oldState.channelId && !newState.channelId) action = "ออกจากห้องเสียง";
      else action = "ย้ายห้องเสียง";
      let executor = null;
      if (oldState.channelId && !newState.channelId) {
        executor = await findExecutor(guild, AuditLogEvent.MemberDisconnect, member.id, oldState.channelId);
      } else if (oldState.channelId && newState.channelId) {
        executor = await findExecutor(guild, AuditLogEvent.MemberMove, member.id, newState.channelId);
      }
      const from = oldState.channelId ? "<#" + oldState.channelId + ">" : "—";
      const to = newState.channelId ? "<#" + newState.channelId + ">" : "—";
      const actor = executor ? "<@" + executor.id + "> (" + executor.tag + ")" : "<@" + member.id + "> (" + member.user.tag + ")";
      const actorLabel = executor ? "ผู้ดำเนินการ" : "สมาชิกที่เปลี่ยนสถานะ / ผู้ดำเนินการไม่พบ";
      events.push({ action, details: "จาก " + from + " ไปยัง " + to, extra: [
        "จาก: " + from, "ไปยัง: " + to, actorLabel + ": " + actor
      ] });
    }

    const voiceFlags = [
      ["selfMute", "ปิดไมค์ด้วยตนเอง", "เปิดไมค์ด้วยตนเอง"],
      ["serverMute", "แอดมินปิดไมค์", "แอดมินเปิดไมค์"],
      ["selfDeaf", "ปิดเสียงด้วยตนเอง", "เปิดเสียงด้วยตนเอง"],
      ["serverDeaf", "แอดมินปิดเสียง", "แอดมินเปิดเสียง"]
    ];
    for (const [key, onLabel, offLabel] of voiceFlags) {
      if (Boolean(oldState[key]) !== Boolean(newState[key])) {
        events.push({
          action: newState[key] ? onLabel : offLabel,
          details: "ห้องเสียง: " + (newState.channelId ? "<#" + newState.channelId + ">" : "ไม่ได้อยู่ในห้องเสียง")
        });
      }
    }
    if (!events.length) return;

    const timestamp = Date.now();
    const username = member.displayName || member.user.tag || member.user.username;
    for (const event of events) {
      recordActivity(guild.id, {
        userId: member.id, username, action: event.action,
        channelId: newState.channelId || oldState.channelId,
        actorId: member.id, actorName: member.user.tag, timestamp,
        details: event.details
      });
    }
    await send(guild, "voice", [
      "🔊 **ON KING MEMBER HISTORY**",
      "สมาชิก: <@" + member.id + "> (" + username + ")",
      ...events.flatMap(event => ["เหตุการณ์: " + event.action, ...(event.extra || []), event.details || ""]),
      "เวลา: " + formatThaiTime(timestamp)
    ].filter(Boolean).join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Voice log failed:", error.message));
  }

  async function onMessageDelete(message) {
    if (!message?.guild || !message.author || message.author.bot || message.webhookId) return;
    const executor = await findExecutor(message.guild, AuditLogEvent.MessageDelete, message.author.id, message.channelId);
    const actor = executor ? "<@" + executor.id + "> (" + executor.tag + ")" : "ไม่สามารถระบุผู้ลบจาก Audit Log ได้";
    const content = String(message.content || "").trim().slice(0, 500) || "[ไม่มีเนื้อหาข้อความ]";
    const timestamp = Date.now();
    recordActivity(message.guild.id, {
      userId: message.author.id, username: message.member?.displayName || message.author.tag,
      action: "ข้อความถูกลบ", channelId: message.channelId,
      actorId: executor?.id || "", actorName: executor?.tag || "", timestamp
    });
    await send(message.guild, "voice", [
      "🗑️ **ON KING MEMBER HISTORY • MESSAGE DELETE**",
      "เจ้าของข้อความ: <@" + message.author.id + "> (" + message.author.tag + ")",
      "ห้อง: <#" + message.channelId + ">",
      "ผู้ลบ: " + actor,
      "เนื้อหา: " + content,
      "เวลา: " + formatThaiTime(timestamp)
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Delete log failed:", error.message));
  }

  async function onMessageUpdate(oldMessage, newMessage) {
    if (!newMessage?.guild || !newMessage.author || newMessage.author.bot || newMessage.webhookId) return;
    if (String(oldMessage.content || "") === String(newMessage.content || "")) return;
    const before = String(oldMessage.content || "[ไม่พบข้อความเดิม]").slice(0, 450);
    const after = String(newMessage.content || "[ข้อความว่าง]").slice(0, 450);
    const timestamp = Date.now();
    recordActivity(newMessage.guild.id, {
      userId: newMessage.author.id, username: newMessage.member?.displayName || newMessage.author.tag,
      action: "แก้ไขข้อความ", channelId: newMessage.channelId, timestamp
    });
    await send(newMessage.guild, "voice", [
      "✏️ **ON KING MEMBER HISTORY • MESSAGE EDIT**",
      "สมาชิก: <@" + newMessage.author.id + "> (" + newMessage.author.tag + ")",
      "ห้อง: <#" + newMessage.channelId + ">",
      "ก่อนแก้ไข: " + before,
      "หลังแก้ไข: " + after,
      "เวลา: " + formatThaiTime(timestamp)
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Edit log failed:", error.message));
  }

  const actionLabels = new Map([
    [AuditLogEvent.MemberKick, "เตะสมาชิกออกจากเซิร์ฟเวอร์"],
    [AuditLogEvent.MemberBanAdd, "แบนสมาชิก"],
    [AuditLogEvent.MemberBanRemove, "ปลดแบนสมาชิก"],
    [AuditLogEvent.MemberUpdate, "แก้ไขข้อมูลสมาชิก"],
    [AuditLogEvent.MemberRoleUpdate, "เพิ่มหรือนำยศสมาชิกออก"],
    [AuditLogEvent.MemberDisconnect, "ตัดสมาชิกออกจากห้องเสียง"],
    [AuditLogEvent.MemberMove, "ย้ายสมาชิกระหว่างห้องเสียง"],
    [AuditLogEvent.ChannelCreate, "สร้างห้อง"],
    [AuditLogEvent.ChannelDelete, "ลบห้อง"],
    [AuditLogEvent.ChannelUpdate, "แก้ไขห้อง"],
    [AuditLogEvent.RoleCreate, "สร้างยศ"],
    [AuditLogEvent.RoleDelete, "ลบยศ"],
    [AuditLogEvent.RoleUpdate, "แก้ไขยศ"],
    [AuditLogEvent.MemberPrune, "นำสมาชิกที่ไม่เคลื่อนไหวออก"],
    [AuditLogEvent.MemberMute, "ปิดไมค์สมาชิก"],
    [AuditLogEvent.MemberDeafen, "ปิดเสียงสมาชิก"],
    [AuditLogEvent.MessageBulkDelete, "ลบข้อความหลายรายการ"]
  ]);

  async function onAuditLogEntry(entry, guild) {
    if (!guild || !entry) return;
    const executor = entry.executor;
    if (!executor || executor.bot || executor.id === client.user?.id) return;
    const label = actionLabels.get(entry.action) || ("ดำเนินการ Audit Log ประเภท " + String(entry.action));
    const targetId = String(entry.targetId || entry.target?.id || "");
    const targetName = entry.target?.tag || entry.target?.name || targetId || "ไม่ระบุเป้าหมาย";
    const timestamp = Number(entry.createdTimestamp) || Date.now();
    const reason = String(entry.reason || "").trim().slice(0, 300);
    recordActivity(guild.id, {
      userId: executor.id, username: executor.tag || executor.username,
      action: "ดำเนินการแอดมิน: " + label,
      actorId: executor.id, actorName: executor.tag || executor.username,
      timestamp, details: "เป้าหมาย: " + targetName + (reason ? " • เหตุผล: " + reason : "")
    });
    if (/^\d{15,25}$/.test(targetId) && targetId !== executor.id) {
      recordActivity(guild.id, {
        userId: targetId, username: targetName, action: "ถูกดำเนินการโดยแอดมิน: " + label,
        actorId: executor.id, actorName: executor.tag || executor.username,
        timestamp, details: reason
      });
    }
    await send(guild, "admin", [
      "👑 **ON KING ADMIN ACTIVITY**",
      "ผู้ดำเนินการ: <@" + executor.id + "> (" + (executor.tag || executor.username) + ")",
      "การดำเนินการ: " + label,
      "เป้าหมาย: " + (targetId ? "<@" + targetId + "> (" + targetName + ")" : targetName),
      "เหตุผล: " + (reason || "ไม่ได้ระบุ"),
      "เวลา: " + formatThaiTime(timestamp)
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Admin audit log failed:", error.message));
  }

  return {
    onMessageCreate, onMemberJoin, onMemberLeave, onVoiceStateUpdate,
    onMessageDelete, onMessageUpdate, onAuditLogEntry,
    getRecentActivity, getConfig, setConfig
  };
}

module.exports = { createAdminLogs, getConfig, setConfig };
