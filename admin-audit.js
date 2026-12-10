"use strict";
const fs = require("node:fs");
const path = require("node:path");
const FILE = path.join(process.cwd(), "on-king-admin-audit.json");
const MAX_EVENTS = 5000;
function readAll() {
  try {
    const value = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ADMIN AUDIT] Read failed:", error.message);
    return {};
  }
}
function recordAdminAuditEvent(guildId, event) {
  if (!guildId || !event || typeof event !== "object") return;
  try {
    const all = readAll();
    const list = Array.isArray(all[guildId]) ? all[guildId] : [];
    list.push({
      id: String(event.id || Date.now() + "-" + Math.random().toString(36).slice(2, 9)),
      at: new Date().toISOString(),
      guildId: String(guildId),
      type: String(event.type || "system").slice(0, 40),
      action: String(event.action || "เหตุการณ์ระบบ").slice(0, 120),
      memberId: event.memberId ? String(event.memberId) : "",
      memberTag: String(event.memberTag || "").slice(0, 100),
      executorId: event.executorId ? String(event.executorId) : "",
      executorTag: String(event.executorTag || "").slice(0, 100),
      channelId: event.channelId ? String(event.channelId) : "",
      channelName: String(event.channelName || "").slice(0, 100),
      fromChannelId: event.fromChannelId ? String(event.fromChannelId) : "",
      fromChannelName: String(event.fromChannelName || "").slice(0, 100),
      toChannelId: event.toChannelId ? String(event.toChannelId) : "",
      toChannelName: String(event.toChannelName || "").slice(0, 100),
      details: String(event.details || "").slice(0, 500),
      reason: String(event.reason || "").slice(0, 300)
    });
    all[guildId] = list.slice(-MAX_EVENTS);
    const temp = FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(all), "utf8");
    fs.renameSync(temp, FILE);
  } catch (error) {
    console.error("[ADMIN AUDIT] Save failed:", error.message);
  }
}
function getAdminAuditEvents(guildId, options = {}) {
  const all = readAll();
  let rows = Array.isArray(all[String(guildId)]) ? all[String(guildId)] : [];
  if (options.type && options.type !== "all") rows = rows.filter(item => item.type === options.type);
  if (options.search) {
    const q = String(options.search).toLowerCase();
    rows = rows.filter(item => [item.action,item.memberTag,item.memberId,item.executorTag,item.executorId,item.channelName,item.details,item.reason].join(" ").toLowerCase().includes(q));
  }
  const limit = Math.max(1, Math.min(200, Number(options.limit) || 100));
  return rows.slice(-limit).reverse();
}
module.exports = { recordAdminAuditEvent, getAdminAuditEvents };
