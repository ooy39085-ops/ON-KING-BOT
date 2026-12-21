"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FILE = path.join(process.cwd(), "on-king-admin-audit.json");
const MAX_EVENTS = 5000;
const RETENTION_DAYS = 90;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;

function readAll() {
  try {
    const value = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("[ADMIN AUDIT] Read failed:", error.message);
    }
    return {};
  }
}

function cleanText(value, maxLength = 200) {
  return String(value ?? "").slice(0, maxLength);
}

function pruneEvents(events, now = Date.now()) {
  const cutoff = now - RETENTION_MS;
  return events.filter(event => {
    if (!event || typeof event !== "object") return false;
    const timestamp = Date.parse(event.at || "");
    // Keep legacy records with an unreadable timestamp rather than deleting data.
    return !Number.isFinite(timestamp) || timestamp >= cutoff;
  }).slice(-MAX_EVENTS);
}

function recordAdminAuditEvent(guildId, event) {
  if (!guildId || !event || typeof event !== "object") return;

  try {
    const all = readAll();
    const key = String(guildId);
    const list = Array.isArray(all[key]) ? all[key] : [];
    const now = new Date();

    list.push({
      id: cleanText(event.id || now.getTime() + "-" + Math.random().toString(36).slice(2, 9), 100),
      at: now.toISOString(),
      guildId: key,
      type: cleanText(event.type || "system", 40),
      action: cleanText(event.action || "เหตุการณ์ระบบ", 120),
      memberId: cleanText(event.memberId, 30),
      memberTag: cleanText(event.memberTag, 100),
      executorId: cleanText(event.executorId, 30),
      executorTag: cleanText(event.executorTag, 100),
      channelId: cleanText(event.channelId, 30),
      channelName: cleanText(event.channelName, 100),
      fromChannelId: cleanText(event.fromChannelId, 30),
      fromChannelName: cleanText(event.fromChannelName, 100),
      toChannelId: cleanText(event.toChannelId, 30),
      toChannelName: cleanText(event.toChannelName, 100),
      details: cleanText(event.details, 500),
      reason: cleanText(event.reason, 300)
    });

    all[key] = pruneEvents(list);
    const temp = FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(all), "utf8");
    fs.renameSync(temp, FILE);
  } catch (error) {
    console.error("[ADMIN AUDIT] Save failed:", error.message);
  }
}

function getAdminAuditEvents(guildId, options = {}) {
  if (!guildId) return [];

  const all = readAll();
  const key = String(guildId);
  let rows = Array.isArray(all[key]) ? all[key] : [];

  // Apply the retention window when reading too, so old records are not shown.
  rows = pruneEvents(rows);

  if (options.type && options.type !== "all") {
    rows = rows.filter(item => item.type === options.type);
  }

  if (options.search) {
    const query = String(options.search).toLowerCase();
    rows = rows.filter(item => [
      item.action,
      item.memberTag,
      item.memberId,
      item.executorTag,
      item.executorId,
      item.channelName,
      item.fromChannelName,
      item.toChannelName,
      item.details,
      item.reason
    ].join(" ").toLowerCase().includes(query));
  }

  const requestedLimit = Number(options.limit) || 100;
  const limit = Math.max(1, Math.min(200, requestedLimit));
  return rows.slice(-limit).reverse();
}

module.exports = {
  recordAdminAuditEvent,
  getAdminAuditEvents,
  RETENTION_DAYS
};
