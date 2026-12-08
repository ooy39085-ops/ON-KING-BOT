"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { AuditLogEvent } = require("discord.js");

const FILE = path.join(process.cwd(), "onking-admin-logs.json");

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ON KING ADMIN LOGS] อ่าน config ไม่สำเร็จ:", error.message);
    return {};
  }
}
function writeStore(data) {
  const temp = FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, FILE);
}
function getConfig(guildId) {
  const value = readStore()[String(guildId)] || {};
  return {
    enabled: value.enabled !== false,
    voiceChannelId: typeof value.voiceChannelId === "string" ? value.voiceChannelId : "",
    messageChannelId: typeof value.messageChannelId === "string" ? value.messageChannelId : ""
  };
}
function setConfig(guildId, patch) {
  const id = String(guildId || "");
  if (!/^\d{15,25}$/.test(id)) throw new Error("Invalid Discord guild ID");
  const all = readStore();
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
  writeStore(all);
  return getConfig(id);
}

function createAdminLogs(client) {
  async function send(guild, kind, content) {
    const config = getConfig(guild.id);
    if (!config.enabled) return false;
    const channelId = kind === "voice" ? config.voiceChannelId : config.messageChannelId;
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
        // Require an exact channel match before attributing an action to a moderator.
        // If Discord omits channel metadata, report the executor as unknown rather than guessing.
        if (channelId && String(item.extra?.channel?.id || "") !== String(channelId)) return false;
        return true;
      });
      return entry?.executor || null;
    } catch {
      return null;
    }
  }

  async function onVoiceStateUpdate(oldState, newState) {
    if (oldState.channelId === newState.channelId) return;
    const member = newState.member || oldState.member;
    if (!member || member.user.bot) return;
    let action;
    if (!oldState.channelId && newState.channelId) action = "เข้าห้องเสียง";
    else if (oldState.channelId && !newState.channelId) action = "ออกจากห้องเสียง";
    else action = "ย้ายห้องเสียง";
    let executor = null;
    if (oldState.channelId && !newState.channelId) {
      executor = await findExecutor(newState.guild, AuditLogEvent.MemberDisconnect, member.id, oldState.channelId);
    } else if (oldState.channelId && newState.channelId) {
      executor = await findExecutor(newState.guild, AuditLogEvent.MemberMove, member.id, newState.channelId);
    }
    const actor = executor ? "<@" + executor.id + "> (" + executor.tag + ")" : "<@" + member.id + "> (" + member.user.tag + ")";
    const from = oldState.channelId ? "<#" + oldState.channelId + ">" : "—";
    const to = newState.channelId ? "<#" + newState.channelId + ">" : "—";
    const actorLabel = executor ? "ผู้ดำเนินการ" : "สมาชิกที่เปลี่ยนสถานะ / ผู้ดำเนินการไม่พบ";
    await send(newState.guild, "voice", [
      "🔊 **ON KING VOICE LOG**",
      "สมาชิก: <@" + member.id + "> (" + member.user.tag + ")",
      "เหตุการณ์: " + action,
      "จาก: " + from,
      "ไปยัง: " + to,
      actorLabel + ": " + actor,
      "เวลา: " + new Date().toISOString()
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Voice log failed:", error.message));
  }

  async function onMessageDelete(message) {
    if (!message?.guild || !message.author || message.author.bot || message.webhookId) return;
    const executor = await findExecutor(message.guild, AuditLogEvent.MessageDelete, message.author.id, message.channelId);
    const actor = executor ? "<@" + executor.id + "> (" + executor.tag + ")" : "ไม่สามารถระบุผู้ลบจาก Audit Log ได้";
    const content = String(message.content || "").trim().slice(0, 500) || "[ไม่มีเนื้อหาข้อความ]";
    await send(message.guild, "message", [
      "🗑️ **ON KING CHAT LOG • MESSAGE DELETE**",
      "เจ้าของข้อความ: <@" + message.author.id + "> (" + message.author.tag + ")",
      "ห้อง: <#" + message.channelId + ">",
      "ผู้ลบ: " + actor,
      "เนื้อหา: " + content,
      "เวลา: " + new Date().toISOString()
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Delete log failed:", error.message));
  }

  async function onMessageUpdate(oldMessage, newMessage) {
    if (!newMessage?.guild || !newMessage.author || newMessage.author.bot || newMessage.webhookId) return;
    if (String(oldMessage.content || "") === String(newMessage.content || "")) return;
    const before = String(oldMessage.content || "[ไม่พบข้อความเดิม]").slice(0, 450);
    const after = String(newMessage.content || "[ข้อความว่าง]").slice(0, 450);
    await send(newMessage.guild, "message", [
      "✏️ **ON KING CHAT LOG • MESSAGE EDIT**",
      "สมาชิก: <@" + newMessage.author.id + "> (" + newMessage.author.tag + ")",
      "ห้อง: <#" + newMessage.channelId + ">",
      "ก่อนแก้ไข: " + before,
      "หลังแก้ไข: " + after,
      "เวลา: " + new Date().toISOString()
    ].join("\n")).catch(error => console.error("[ON KING ADMIN LOGS] Edit log failed:", error.message));
  }

  return { onVoiceStateUpdate, onMessageDelete, onMessageUpdate, getConfig, setConfig };
}

module.exports = { createAdminLogs, getConfig, setConfig };
