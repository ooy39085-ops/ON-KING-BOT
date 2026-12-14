"use strict";

const http = require("node:http");
const { GatewayIntentBits } = require("discord.js");
const { renderArthurSecurityCard } = require("./card-renderer");
const { getAdminAuditEvents, recordAdminAuditEvent } = require("./admin-audit");
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");
const {
  getPermanentVoiceChannelId,
  getPermanentVoiceConnection,
  setPermanentVoiceChannel,
  setPermanentVoiceMute
} = require("./voice-presence");
const CARD_SETTINGS_FILE = path.join(process.cwd(), "on-king-card-settings.json");

const PORT = Number(process.env.PORT || 8080);
const SUPABASE_URL = (process.env.SUPABASE_URL || "https://alfaddeavpefqobspvxt.supabase.co").replace(/\/$/, "");
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
const DEFAULT_DASHBOARD_ORIGINS = ["https://onking1510u.netlify.app", "https://on-king-website.onking-1510.workers.dev"];
const ALLOWED_ORIGINS = [...new Set([
  ...DEFAULT_DASHBOARD_ORIGINS,
  ...(process.env.DASHBOARD_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean)
])];
const mutationWindows = new Map();
const presenceCache = new Map();
const PRESENCE_CACHE_TTL_MS = 15_000;

function sendJson(response, status, payload, origin) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(origin ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" } : {})
  });
  response.end(JSON.stringify(payload));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let rejected = false;
    request.on("data", chunk => {
      if (rejected) return;
      raw += chunk.toString("utf8");
      if (Buffer.byteLength(raw, "utf8") > 32 * 1024) {
        rejected = true;
        reject(Object.assign(new Error("คำขอมีขนาดใหญ่เกินไป"), { status: 413 }));
        request.resume();
      }
    });
    request.on("end", () => {
      if (rejected) return;
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch { reject(Object.assign(new Error("รูปแบบ JSON ไม่ถูกต้อง"), { status: 400 })); }
    });
    request.on("error", error => {
      if (!rejected) reject(error);
    });
  });
}

function enforceMutationLimit(request, userId) {
  const key = String(userId || request.socket.remoteAddress || "unknown");
  const now = Date.now();
  const current = mutationWindows.get(key);
  if (!current || now - current.startedAt >= 60_000) {
    mutationWindows.set(key, { startedAt: now, count: 1 });
    return;
  }
  current.count += 1;
  if (current.count > 10) {
    const error = new Error("ส่งคำสั่งถี่เกินไป กรุณารอสักครู่แล้วลองใหม่");
    error.status = 429;
    throw error;
  }
}

async function getAuthenticatedAdmin(request) {
  if (!SUPABASE_KEY) {
    const error = new Error("ยังไม่ได้ตั้งค่า Supabase publishable/anon key บน Hostrix");
    error.status = 503;
    throw error;
  }

  const match = String(request.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const error = new Error("กรุณาเข้าสู่ระบบก่อนใช้งาน");
    error.status = 401;
    throw error;
  }

  const token = match[1];
  const userResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token }
  });
  if (!userResponse.ok) {
    const error = new Error("เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่");
    error.status = 401;
    throw error;
  }

  const user = await userResponse.json();
  if (!user || !user.id) {
    const error = new Error("ไม่สามารถตรวจสอบบัญชีผู้ใช้ได้");
    error.status = 401;
    throw error;
  }

  const rolesUrl = new URL(SUPABASE_URL + "/rest/v1/user_roles");
  rolesUrl.searchParams.set("select", "role");
  rolesUrl.searchParams.set("user_id", "eq." + user.id);
  const rolesResponse = await fetch(rolesUrl, {
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token }
  });
  if (!rolesResponse.ok) {
    const error = new Error("ตรวจสอบสิทธิ์ Owner/Admin จาก Supabase ไม่สำเร็จ");
    error.status = 403;
    throw error;
  }

  const roles = await rolesResponse.json();
  const roleNames = Array.isArray(roles) ? roles.map(item => String(item.role || "").toLowerCase()) : [];
  const role = roleNames.includes("owner") ? "owner" : roleNames.includes("admin") ? "admin" : "";
  if (!role) {
    const error = new Error("หน้านี้อนุญาตเฉพาะ Owner และ Admin เท่านั้น");
    error.status = 403;
    throw error;
  }
  return { user, role, accessToken: token };
}

async function getWebsiteDisplayName(actor) {
  const user = actor?.user || {};
  const userId = String(user.id || "");
  if (userId && SUPABASE_KEY && actor?.accessToken) {
    try {
      const profileUrl = new URL(SUPABASE_URL + "/rest/v1/profiles");
      profileUrl.searchParams.set("select", "display_name,username");
      profileUrl.searchParams.set("id", "eq." + userId);
      profileUrl.searchParams.set("limit", "1");
      const response = await fetch(profileUrl, {
        headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + actor.accessToken }
      });
      if (response.ok) {
        const rows = await response.json();
        const profile = Array.isArray(rows) ? rows[0] : null;
        const displayName = String(profile?.display_name || profile?.username || "").trim();
        if (displayName) return displayName.slice(0, 100);
      } else {
        console.warn("[ADMIN AUDIT] Could not load website display name:", response.status);
      }
    } catch (error) {
      console.warn("[ADMIN AUDIT] Could not load website display name:", error.message);
    }
  }
  const metadata = user.user_metadata || {};
  const fallback = metadata.display_name || metadata.full_name || metadata.name || metadata.username;
  return String(fallback || "สมาชิก ON KING").trim().slice(0, 100);
}

async function getDiscordLinkedUser(request) {
  if (!SUPABASE_KEY) { const e = new Error("ยังไม่ได้ตั้งค่า Supabase publishable/anon key บน Hostrix"); e.status = 503; throw e; }
  const match = String(request.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match) { const e = new Error("กรุณาเข้าสู่ระบบเว็บไซต์ก่อน"); e.status = 401; throw e; }
  const accessToken = match[1];
  const userResponse = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + accessToken } });
  if (!userResponse.ok) { const e = new Error("เซสชันเว็บไซต์หมดอายุ กรุณาเข้าสู่ระบบใหม่"); e.status = 401; throw e; }
  const user = await userResponse.json();
  const discordToken = String(request.headers["x-discord-access-token"] || "");
  if (!discordToken) { const e = new Error("กรุณาเชื่อมบัญชี Discord และอนุญาตสิทธิ์ดูรายชื่อเซิร์ฟเวอร์"); e.status = 401; throw e; }
  const meResponse = await fetch("https://discord.com/api/v10/users/@me", { headers: { Authorization: "Bearer " + discordToken } });
  if (!meResponse.ok) { const e = new Error("โทเคน Discord หมดอายุหรือไม่ถูกต้อง กรุณาเชื่อม Discord ใหม่"); e.status = 401; throw e; }
  const discordMe = await meResponse.json();
  const identities = Array.isArray(user.identities) ? user.identities : [];
  const linked = identities.some(identity => identity.provider === "discord" && [identity.id, identity.identity_data?.sub, identity.identity_data?.provider_id, identity.identity_data?.id].some(value => String(value || "") === String(discordMe.id)));
  if (!linked) { const e = new Error("บัญชี Discord นี้ยังไม่ได้เชื่อมกับบัญชีเว็บไซต์ ON KING"); e.status = 403; throw e; }
  const guildResponse = await fetch("https://discord.com/api/v10/users/@me/guilds", { headers: { Authorization: "Bearer " + discordToken } });
  if (!guildResponse.ok) { const e = new Error("ไม่สามารถอ่านรายชื่อเซิร์ฟเวอร์ Discord ได้"); e.status = 403; throw e; }
  const guilds = await guildResponse.json();
  return { user, discordMe, guilds: Array.isArray(guilds) ? guilds : [] };
}
function canManageDiscordGuild(guild) {
  if (!guild) return false;
  if (guild.owner === true) return true;
  // Discord permission bits: ADMINISTRATOR (0x8) and MANAGE_GUILD (0x20).
  try { return (BigInt(guild.permissions || "0") & 0x28n) !== 0n; }
  catch { return false; }
}
async function requireDiscordGuildManager(request, client, guildId) {
  const actor = await getDiscordLinkedUser(request);
  const guild = actor.guilds.find(item => item.id === String(guildId));
  if (!canManageDiscordGuild(guild)) {
    const e = new Error("ต้องเป็นเจ้าของเซิร์ฟเวอร์ หรือมีสิทธิ์ Administrator / Manage Server ใน Discord จึงจะแต่งการ์ดได้");
    e.status = 403;
    throw e;
  }
  const botGuild = client.guilds.cache.get(String(guildId));
  if (!botGuild) { const e = new Error("ยังไม่พบ ON KING BOT ในเซิร์ฟเวอร์นี้ กรุณาเพิ่มบอทก่อน"); e.status = 404; throw e; }
  return { ...actor, botGuild };
}
function readAllCardSettings() {
  try { const value = JSON.parse(fs.readFileSync(CARD_SETTINGS_FILE, "utf8")); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}
function sanitizeCardSettings(input) {
  const allowedText = ["coupleTitle","coupleMessage","coupleFooter","divorceTitle","divorceMessage","divorceFooter","coupleAnnouncementTitle","coupleAnnouncementText","divorceAnnouncementTitle","divorceAnnouncementText"];
  const out = {};
  for (const key of allowedText) if (input[key] !== undefined) out[key] = String(input[key]).trim().slice(0, key.endsWith("AnnouncementTitle") ? 80 : key.endsWith("AnnouncementText") ? 1000 : key.endsWith("Title") ? 48 : 100);
  if (input.announcementMentionsEnabled !== undefined) out.announcementMentionsEnabled = input.announcementMentionsEnabled === true || input.announcementMentionsEnabled === "true";
  for (const key of ["cardShowDate","cardShowMessage"]) if (input[key] !== undefined) out[key] = input[key] === true || input[key] === "true";
  const allowedColors = ["accent","coupleBackground1","coupleBackground2","divorceBackground1","divorceBackground2"];
  for (const key of allowedColors) if (input[key] !== undefined && /^#[0-9a-f]{6}$/i.test(String(input[key]))) out[key] = String(input[key]);
  for (const key of ["coupleBackgroundImageUrl","divorceBackgroundImageUrl"]) {
    if (input[key] === undefined) continue;
    const value = String(input[key] || "").trim();
    if (!value) { out[key] = ""; continue; }
    try {
      const parsed = new URL(value);
      const expectedPrefix = SUPABASE_URL + "/storage/v1/object/public/Site-Assets/cupid-cards/";
      if (parsed.protocol === "https:" && value.startsWith(expectedPrefix) && !parsed.search && !parsed.hash) out[key] = value;
    } catch {}
  }
  if (input.cardLayout && typeof input.cardLayout === "object" && !Array.isArray(input.cardLayout)) {
    const keys = ["avatar1","avatar2","title","message","date","time","name1","name2","footer"];
    const cleanMode = source => {
      if (!source || typeof source !== "object" || Array.isArray(source)) return undefined;
      const result = {};
      for (const key of keys) {
        const item = source[key];
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const clean = {};
        for (const [field, min, max] of [["x",0,1536],["y",0,512],["w",35,1200],["h",20,500],["fontSize",12,90]]) {
          const value = Number(item[field]);
          if (Number.isFinite(value) && value >= min && value <= max) clean[field] = Math.round(value * 100) / 100;
        }
        if (Object.keys(clean).length) result[key] = clean;
      }
      return result;
    };
    const couple = cleanMode(input.cardLayout.couple);
    const divorce = cleanMode(input.cardLayout.divorce);
    if (couple || divorce) out.cardLayout = { ...(couple ? {couple} : {}), ...(divorce ? {divorce} : {}) };
  }
  const numericRanges = {
    avatarLeftX: [50, 420], avatarRightX: [900, 1236], avatarTop: [40, 200], avatarSize: [120, 300],
    titleY: [90, 220], messageY: [300, 410], dateY: [370, 460], nameY: [330, 450], footerY: [440, 505]
  };
  for (const [key, [min, max]] of Object.entries(numericRanges)) {
    if (input[key] === undefined || input[key] === "") continue;
    const value = Number(input[key]);
    if (Number.isFinite(value) && value >= min && value <= max) out[key] = Math.round(value);
  }
  if (input.layout && typeof input.layout === "object" && !Array.isArray(input.layout)) {
    const layoutKeys = ["avatar1","avatar2","title","message","date","time","name1","name2","footer"];
    const layout = {};
    for (const key of layoutKeys) {
      const item = input.layout[key];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const limits = { x: [0, 1536], y: [0, 512], w: [80, 1200], h: [20, 420], fontSize: [12, 90] };
      const clean = {};
      for (const [field, [min, max]] of Object.entries(limits)) {
        const value = Number(item[field]);
        if (Number.isFinite(value) && value >= min && value <= max) clean[field] = Math.round(value);
      }
      if (Object.keys(clean).length) {
        if (key.startsWith("avatar")) clean.h = clean.w = Math.max(80, Math.min(420, clean.w || 244));
        layout[key] = clean;
      }
    }
    if (Object.keys(layout).length) out.layout = layout;
  }
  return out;
}
function saveAllCardSettings(settings) {
  const temp = CARD_SETTINGS_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(settings, null, 2), "utf8");
  fs.renameSync(temp, CARD_SETTINGS_FILE);
}
function getGuild(client, guildId) {
  if (!guildId) {
    const error = new Error("กรุณาระบุ guildId");
    error.status = 400;
    throw error;
  }
  const guild = client.guilds.cache.get(String(guildId));
  if (!guild) {
    const error = new Error("ไม่พบเซิร์ฟเวอร์ Discord นี้ หรือบอทยังไม่ได้เข้าร่วม");
    error.status = 404;
    throw error;
  }
  return guild;
}

const DASHBOARD_SETTINGS_FILE = path.join(process.cwd(), "on-king-dashboard-settings.json");
function readDashboardSettings() {
  try {
    const value = JSON.parse(fs.readFileSync(DASHBOARD_SETTINGS_FILE, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {};
  }
}
function writeDashboardSettings(value) {
  const temp = DASHBOARD_SETTINGS_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temp, DASHBOARD_SETTINGS_FILE);
}


async function buildArthurSecurityReport(guild) {
  const me = await guild.members.fetchMe();
  const all = readDashboardSettings();
  const reportChannelId = all.arthurSecurity?.[guild.id]?.reportChannelId || "";
  const reportChannel = reportChannelId ? await guild.channels.fetch(reportChannelId).catch(() => null) : null;
  const checks = [
    { key: "viewChannels", ok: me.permissions.has("ViewChannel"), title: "ดูห้องในเซิร์ฟเวอร์", detail: "สิทธิ์ View Channel" },
    { key: "manageMessages", ok: me.permissions.has("ManageMessages"), title: "จัดการข้อความ", detail: "สิทธิ์ Manage Messages" },
    { key: "manageRoles", ok: me.permissions.has("ManageRoles"), title: "จัดการยศ", detail: "สิทธิ์ Manage Roles" },
    { key: "viewAuditLog", ok: me.permissions.has("ViewAuditLog"), title: "ดู Audit Log", detail: "สิทธิ์ View Audit Log" },
    { key: "sendMessages", ok: [...guild.channels.cache.values()].some(ch => ch.isTextBased() && ch.permissionsFor(me)?.has("SendMessages")), title: "ส่งข้อความ", detail: "มีอย่างน้อยหนึ่งห้องที่ส่งข้อความได้" }
  ];
  const usableChannel = reportChannel && reportChannel.isTextBased() && typeof reportChannel.send === "function";
  checks.push({ key: "reportChannel", ok: Boolean(usableChannel), title: "ห้องรายงาน Arthur", detail: "บอทเข้าถึงห้องรายงานได้" });
  const findings = checks.filter(x => !x.ok).map(x => ({ severity: "warning", title: x.title, detail: x.detail + " ยังไม่พร้อม", recommendation: x.key === "reportChannel" ? "เลือกห้องรายงานและให้บอทมีสิทธิ์ View Channel, Send Messages และ Attach Files" : "เปิดสิทธิ์นี้ให้ ON KING BOT ใน Discord Server Settings" }));
  const passed = checks.filter(x => x.ok).length;
  const total = checks.length;
  return { checks, findings, recommendations: findings.map(x => x.recommendation), reportChannel: Boolean(usableChannel), reportChannelObject: usableChannel ? reportChannel : null, score: Math.round((passed / total) * 100), passed, total, checkedAt: new Date().toISOString(), scope: "ตรวจสอบสิทธิ์พื้นฐานของบอท ไม่ใช่การสแกนช่องโหว่ทั้งเซิร์ฟเวอร์" };
}
async function sendArthurSecurityReport(guild, report) {
  const channel = report.reportChannelObject;
  if (!channel) throw new Error("ยังไม่ได้ตั้งห้องรายงาน Arthur หรือบอทเข้าถึงห้องไม่ได้");
  const warnings = report.findings.filter(item => item.severity === "warning").length;
  const lines = report.findings.length ? report.findings.map(item => "• **" + item.title + "** — " + item.detail + "\\nคำแนะนำ: " + item.recommendation).join("\\n") : "ไม่พบจุดที่ต้องแก้ไขจากรายการตรวจสอบพื้นฐาน";
  const me = await guild.members.fetchMe();
  const perms = channel.permissionsFor(me);
  if (!perms?.has("ViewChannel") || !perms?.has("SendMessages") || !perms?.has("AttachFiles")) throw new Error("บอทต้องมีสิทธิ์ View Channel, Send Messages และ Attach Files ในห้องรายงาน");
  const botAvatarUrl = guild.client.user?.displayAvatarURL({ extension: "png", size: 256 }) || "";
  const image = await renderArthurSecurityCard(report, botAvatarUrl);
  const sent = await channel.send({
    files: [{ attachment: image, name: "on-king-security-report.png" }],
    allowedMentions: { parse: [] }
  });
  console.log("[ARTHUR SECURITY] Report sent to #" + channel.name + " for guild " + guild.id + "; score=" + report.score);
  return sent;
}

async function handleRequest(request, response, client) {
  const requestUrl = new URL(request.url, "http://localhost");
  const origin = request.headers.origin || "";
  const allowedOrigin = origin && ALLOWED_ORIGINS.includes(origin) ? origin : "";

  if (origin && !allowedOrigin) return sendJson(response, 403, { error: "Origin นี้ไม่ได้รับอนุญาต" });
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      ...(allowedOrigin ? { "Access-Control-Allow-Origin": allowedOrigin, "Vary": "Origin" } : {}),
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Discord-Access-Token",
      "Access-Control-Max-Age": "600"
    });
    return response.end();
  }

  if (request.method === "GET" && requestUrl.pathname === "/health") {
    return sendJson(response, 200, {
      ok: true, api: "ON KING Dashboard API", discordReady: Boolean(client.isReady()),
      timestamp: new Date().toISOString()
    }, allowedOrigin);
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/card-guilds") {
    try {
      const actor = await getDiscordLinkedUser(request);
      const owned = actor.guilds.filter(guild => canManageDiscordGuild(guild) && client.guilds.cache.has(guild.id))
        .map(guild => ({ id: guild.id, name: guild.name, icon: guild.icon, memberCount: guild.approximate_member_count || null }));
      return sendJson(response, 200, { ok: true, guilds: owned }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/card-settings") {
    try {
      const guildId = requestUrl.searchParams.get("guildId");
      await requireDiscordGuildManager(request, client, guildId);
      const settings = readAllCardSettings()[guildId] || {};
      return sendJson(response, 200, { ok: true, settings }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
  }
  if (request.method === "POST" && requestUrl.pathname === "/api/card-settings") {
    try {
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const actor = await requireDiscordGuildManager(request, client, guildId);
      enforceMutationLimit(request, actor.user.id);
      const settings = readAllCardSettings();
      settings[guildId] = { ...(settings[guildId] || {}), ...sanitizeCardSettings(body.settings || {}), updatedAt: new Date().toISOString() };
      saveAllCardSettings(settings);
      return sendJson(response, 200, { ok: true, settings: settings[guildId], message: "บันทึกธีมการ์ดของเซิร์ฟเวอร์นี้เรียบร้อยแล้ว" }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/link-discord-account") {
    try {
      const actor = await getDiscordLinkedUser(request);
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      if (!/^\d{15,22}$/.test(guildId)) {
        return sendJson(response, 400, { error: "กรุณาระบุ Discord Server ID ให้ถูกต้อง" }, allowedOrigin);
      }

      if (!actor.guilds.some(guild => guild.id === guildId)) {
        return sendJson(response, 403, { error: "บัญชี Discord นี้ไม่ได้เป็นสมาชิกของเซิร์ฟเวอร์ ON KING" }, allowedOrigin);
      }

      const syncSecret = process.env.DISCORD_SYNC_SECRET || "";
      if (!syncSecret) {
        return sendJson(response, 503, { error: "ยังไม่ได้ตั้งค่า DISCORD_SYNC_SECRET บน Hostrix" }, allowedOrigin);
      }

      const guild = client.guilds.cache.get(guildId);
      if (!guild || !client.isReady()) {
        return sendJson(response, 503, { error: "ON KING BOT ยังไม่พร้อมหรือไม่ได้อยู่ในเซิร์ฟเวอร์นี้" }, allowedOrigin);
      }

      const member = await guild.members.fetch(actor.discordMe.id).catch(() => null);
      if (!member) {
        return sendJson(response, 404, { error: "ไม่พบสมาชิก Discord ในเซิร์ฟเวอร์ ON KING" }, allowedOrigin);
      }

      const roles = member.roles.cache
        .filter(role => role.id !== guild.id)
        .map(role => ({
          id: role.id,
          name: role.name,
          color: role.hexColor,
          position: role.position,
          icon: typeof role.iconURL === "function" ? role.iconURL({ size: 64 }) : null
        }));

      const memberPayload = {
        discord_user_id: member.user.id,
        username: member.user.username,
        global_name: member.user.globalName || null,
        display_name: member.displayName || member.user.username,
        nickname: member.nickname || null,
        avatar_url: member.user.displayAvatarURL({ extension: "png", size: 256 }),
        is_bot: member.user.bot,
        is_in_guild: true,
        role_ids: roles.map(role => role.id),
        roles,
        joined_at: member.joinedAt ? member.joinedAt.toISOString() : null
      };

      const syncHeaders = {
        "Content-Type": "application/json",
        "x-onking-sync-secret": syncSecret
      };
      if (SUPABASE_KEY) syncHeaders.apikey = SUPABASE_KEY;

      const syncUrl = SUPABASE_URL + "/functions/v1/discord-member-sync";
      const snapshotResponse = await fetch(syncUrl, {
        method: "POST",
        headers: syncHeaders,
        body: JSON.stringify({ guild_id: guildId, members: [memberPayload] })
      });
      const snapshotResult = await snapshotResponse.json().catch(() => ({}));
      if (!snapshotResponse.ok || snapshotResult.ok !== true) {
        console.error("Discord member snapshot sync failed:", snapshotResponse.status, snapshotResult.error || "");
        return sendJson(response, 502, { error: "ซิงก์ข้อมูลสมาชิก Discord ลงฐานข้อมูลไม่สำเร็จ กรุณาลองใหม่" }, allowedOrigin);
      }

      const linkResponse = await fetch(syncUrl, {
        method: "POST",
        headers: syncHeaders,
        body: JSON.stringify({
          action: "link_discord_account",
          guild_id: guildId,
          discord_user_id: actor.discordMe.id,
          user_id: actor.user.id
        })
      });
      const linkResult = await linkResponse.json().catch(() => ({}));
      if (!linkResponse.ok || linkResult.ok !== true) {
        console.error("Discord account link sync failed:", linkResponse.status, linkResult.error || "");
        return sendJson(response, linkResponse.status === 404 ? 404 : 502, {
          error: linkResult.error || "บันทึกการเชื่อมบัญชี Discord ไม่สำเร็จ"
        }, allowedOrigin);
      }

      return sendJson(response, 200, {
        ok: true,
        linked: true,
        guildId,
        discordUserId: actor.discordMe.id,
        message: "เชื่อมบัญชี Discord และซิงก์รายชื่อสมาชิกเรียบร้อยแล้ว"
      }, allowedOrigin);
    } catch (error) {
      return sendJson(response, Number(error.status) || 500, {
        error: error.message || "เชื่อมบัญชี Discord ไม่สำเร็จ"
      }, allowedOrigin);
    }
  }

  try {
    const actor = await getAuthenticatedAdmin(request);

    if (request.method === "GET" && requestUrl.pathname === "/api/dashboard") {
      const guilds = [...client.guilds.cache.values()];
      const guildList = guilds.map(guild => ({
        id: guild.id, name: guild.name, icon: guild.iconURL({ size: 64 }), memberCount: guild.memberCount || 0
      }));
      const online = Boolean(client.isReady() && client.user);
      return sendJson(response, 200, {
        ok: true,
        actorRole: actor.role,
        status: online ? "online" : "starting",
        bot: {
          online,
          status: online ? "online" : "starting",
          id: client.user ? client.user.id : null,
          username: client.user ? client.user.username : "ON KING BOT",
          tag: client.user ? client.user.tag : null,
          avatar: client.user ? client.user.displayAvatarURL({ size: 128 }) : null
        },
        guildCount: guilds.length,
        memberCount: guildList.reduce((total, guild) => total + guild.memberCount, 0),
        guilds: guildList
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/channels") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter(channel => channel.isTextBased() && typeof channel.send === "function")
        .map(channel => ({ id: channel.id, name: channel.name, type: channel.type, parentId: channel.parentId || null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return sendJson(response, 200, { ok: true, channels }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/config-channels") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter(channel => channel.isTextBased() || channel.type === 4)
        .map(channel => ({ id: channel.id, name: channel.name, type: channel.type, parentId: channel.parentId || null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return sendJson(response, 200, { ok: true, channels }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/sweet-match/config") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      return sendJson(response, 200, { ok: true, config: client.getSweetMatchSettings?.(guild.id) || {} }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/sweet-match/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      const panel = String(body.panelChannelId || "");
      const category = String(body.categoryChannelId || "");
      const panelChannel = panel ? await guild.channels.fetch(panel).catch(() => null) : null;
      const categoryChannel = category ? await guild.channels.fetch(category).catch(() => null) : null;
      if (!panelChannel || panelChannel.type !== 0 || !categoryChannel || categoryChannel.type !== 4) return sendJson(response, 400, { error: "กรุณาเลือกห้องข้อความและหมวดหมู่ห้องเสียงให้ถูกต้อง" }, allowedOrigin);
      const me = await guild.members.fetchMe();
      if (!panelChannel.permissionsFor(me)?.has(["ViewChannel", "SendMessages", "EmbedLinks"]) || !categoryChannel.permissionsFor(me)?.has(["ViewChannel", "ManageChannels", "MoveMembers"])) return sendJson(response, 403, { error: "บอทยังไม่มีสิทธิ์ที่จำเป็นในห้องหรือหมวดหมู่ที่เลือก" }, allowedOrigin);
      const config = client.setSweetMatchSettings?.(guild.id, { panelChannelId: panel, categoryChannelId: category });
      if (!config) return sendJson(response, 503, { error: "Sweet Match ยังไม่พร้อมบันทึกการตั้งค่า" }, allowedOrigin);
      return sendJson(response, 200, { ok: true, config, message: "บันทึกการตั้งค่า Sweet Match แล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/cupid/config") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      return sendJson(response, 200, { ok: true, config: client.cupid?.getGuildSettings(guild.id) || {} }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/cupid/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      const fields = ["marriageRequestChannelId", "marriageAnnouncementChannelId", "divorceRequestChannelId", "divorceAnnouncementChannelId"];
      const channels = {};
      for (const field of fields) {
        const id = String(body.channels?.[field] || "");
        const channel = id ? await guild.channels.fetch(id).catch(() => null) : null;
        if (!channel || channel.type !== 0) return sendJson(response, 400, { error: "กรุณาเลือกห้องข้อความให้ครบทั้ง 4 ห้อง" }, allowedOrigin);
        channels[field] = id;
      }
      if (new Set(Object.values(channels)).size !== 4) return sendJson(response, 400, { error: "กรุณาเลือกห้อง CUPID ทั้ง 4 ห้องให้แยกจากกัน" }, allowedOrigin);
      const me = await guild.members.fetchMe();
      for (const id of Object.values(channels)) {
        const channel = guild.channels.cache.get(id);
        if (!channel?.permissionsFor(me)?.has(["ViewChannel", "SendMessages", "EmbedLinks"])) return sendJson(response, 403, { error: "บอทยังไม่มีสิทธิ์ View Channel, Send Messages และ Embed Links ในทุกห้อง" }, allowedOrigin);
      }
      const config = client.cupid.setGuildSettings(guild.id, channels);
      await client.cupid.publishPanels(guild.id);
      return sendJson(response, 200, { ok: true, config: client.cupid.getGuildSettings(guild.id), message: "บันทึกการตั้งค่า CUPID และเผยแพร่แผงปุ่มในห้องคำขอแล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/arthur-ai/config") {
      getGuild(client, requestUrl.searchParams.get("guildId"));
      const status = client.arthurAI?.getStatus?.() || {};
      const file = path.join(process.cwd(), "on-king-arthur-data.json");
      let data = {}; try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
      return sendJson(response, 200, { ok: true, config: { channelId: data.channelId || "", channelConfigured: Boolean(data.channelId), apiKeyConfigured: Boolean(status.apiKeyConfigured), dailyUsage: Number(data.usage?.total || 0) } }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/arthur-ai/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      const channelId = String(body.channelId || "");
      const channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null;
      if (!channel || !channel.isTextBased() || typeof channel.send !== "function") return sendJson(response, 400, { error: "ไม่พบห้องข้อความ Arthur AI ที่เลือก" }, allowedOrigin);
      if (!client.arthurAI?.setChannel) return sendJson(response, 503, { error: "Arthur AI ยังไม่พร้อมใช้งาน" }, allowedOrigin);
      client.arthurAI.setChannel(channel.id);
      const status = client.arthurAI.getStatus();
      return sendJson(response, 200, { ok: true, message: "บันทึกห้อง Arthur AI แล้ว", config: { channelId: channel.id, channelConfigured: true, apiKeyConfigured: Boolean(status.apiKeyConfigured), dailyUsage: 0 } }, allowedOrigin);
    }


    if (request.method === "GET" && requestUrl.pathname === "/api/admin-control/events") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      const type = String(requestUrl.searchParams.get("type") || "all");
      const search = String(requestUrl.searchParams.get("search") || "").slice(0, 100);
      const limit = Math.max(1, Math.min(200, Number(requestUrl.searchParams.get("limit")) || 100));
      const events = getAdminAuditEvents(guild.id, { type, search, limit });
      return sendJson(response, 200, { ok: true, guildId: guild.id, events, count: events.length, updatedAt: new Date().toISOString() }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/admin-control/voice") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter(channel => channel.isVoiceBased())
        .map(channel => ({
          id: channel.id, name: channel.name, parentId: channel.parentId || null,
          members: [...channel.members.values()].filter(member => !member.user.bot).map(member => ({
            id: member.id, tag: member.user.tag, displayName: member.displayName,
            avatar: member.user.displayAvatarURL({ extension: "png", size: 64 })
          }))
        }))
        .filter(channel => channel.members.length > 0 || channel.id);
      const membersInVoice = channels.reduce((sum, channel) => sum + channel.members.length, 0);
      return sendJson(response, 200, { ok: true, guildId: guild.id, channels, membersInVoice, updatedAt: new Date().toISOString() }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/admin-logs/config") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      const all = readDashboardSettings();
      const saved = all.adminLogs?.[guild.id] || {};
      const legacy = saved.messageChannelId || "";
      return sendJson(response, 200, {
        ok: true,
        config: {
          enabled: saved.enabled !== false,
          memberChannelId: saved.memberChannelId || legacy,
          adminChannelId: saved.adminChannelId || legacy,
          voiceChannelId: saved.voiceChannelId || "",
          messageChannelId: saved.messageChannelId || saved.adminChannelId || ""
        },
        auditLogAccess: Boolean(guild.members.me?.permissions.has("ViewAuditLog"))
      }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/admin-logs/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      const memberId = String(body.memberChannelId || "");
      const adminId = String(body.adminChannelId || body.messageChannelId || "");
      const voiceId = String(body.voiceChannelId || "");
      const selected = [memberId, adminId, voiceId].filter(Boolean);
      if (body.enabled !== false && selected.length !== 3) {
        return sendJson(response, 400, { error: "กรุณาเลือกห้องประวัติสมาชิก ประวัติการเปลี่ยนแปลง และประวัติเสียงให้ครบทั้ง 3 ห้อง" }, allowedOrigin);
      }
      if (new Set(selected).size !== selected.length) {
        return sendJson(response, 400, { error: "กรุณาเลือกห้อง Log ทั้ง 3 ห้องไม่ให้ซ้ำกัน" }, allowedOrigin);
      }
      const botMember = guild.members.me || await guild.members.fetchMe();
      for (const id of selected) {
        const channel = await guild.channels.fetch(id).catch(() => null);
        if (!channel || channel.guildId !== guild.id || !channel.isTextBased() || typeof channel.send !== "function") {
          return sendJson(response, 400, { error: "กรุณาเลือกห้องข้อความในเซิร์ฟเวอร์นี้ให้ถูกต้อง" }, allowedOrigin);
        }
        const everyoneCanView = channel.permissionsFor(guild.roles.everyone)?.has("ViewChannel");
        const botCanSend = channel.permissionsFor(botMember)?.has(["ViewChannel", "SendMessages"]);
        if (everyoneCanView !== false) {
          return sendJson(response, 400, { error: "ห้อง Log ต้องปิดการมองเห็นสำหรับ @everyone ก่อนบันทึก" }, allowedOrigin);
        }
        if (!botCanSend) {
          return sendJson(response, 400, { error: "ON KING BOT ต้องมีสิทธิ์ View Channel และ Send Messages ในห้อง Log ทั้ง 3 ห้อง" }, allowedOrigin);
        }
      }
      const all = readDashboardSettings();
      all.adminLogs ||= {};
      const previous = all.adminLogs[guild.id] || {};
      const nextConfig = {
        enabled: body.enabled !== false,
        memberChannelId: memberId,
        adminChannelId: adminId,
        voiceChannelId: voiceId,
        // Keep the legacy key for older bot code and existing dashboards.
        messageChannelId: adminId,
        updatedAt: new Date().toISOString()
      };
      const channelName = async id => {
        if (!id) return "ไม่ได้เลือก";
        const channel = await guild.channels.fetch(id).catch(() => null);
        return channel ? "#" + channel.name : id;
      };
      const oldMember = previous.memberChannelId || previous.messageChannelId || "";
      const oldAdmin = previous.adminChannelId || previous.messageChannelId || "";
      const [om, nm, oa, na, ov, nv] = await Promise.all([
        channelName(oldMember), channelName(memberId), channelName(oldAdmin), channelName(adminId),
        channelName(previous.voiceChannelId || ""), channelName(voiceId)
      ]);
      const changes = [
        "ประวัติสมาชิก: " + om + " → " + nm,
        "ประวัติการเปลี่ยนแปลง: " + oa + " → " + na,
        "ประวัติเสียง: " + ov + " → " + nv,
        "สถานะระบบ: " + (previous.enabled === false ? "ปิด" : "เปิด") + " → " + (nextConfig.enabled ? "เปิด" : "ปิด")
      ];
      all.adminLogs[guild.id] = nextConfig;
      writeDashboardSettings(all);
      const executorName = await getWebsiteDisplayName(actor);
      recordAdminAuditEvent(guild.id, {
        type: "admin", action: "เปลี่ยนการตั้งค่าห้องบันทึก",
        executorId: actor.user.id, executorTag: executorName, details: changes.join(" • ")
      });
      return sendJson(response, 200, {
        ok: true, config: nextConfig,
        auditLogAccess: Boolean(botMember.permissions.has("ViewAuditLog")),
        message: "บันทึกห้องประวัติทั้ง 3 ระบบแล้ว"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/security/config") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      const all = readDashboardSettings();
      const defaults = { enabled: false, antiSpam: true, antiLink: true, blockDiscordInvites: true, blockShortLinks: true, blockSuspiciousLinks: true, blockAllLinks: false, dmNotice: true, alertChannelId: "", exemptChannelIds: [], blockedDomains: [], maxMessages: 5, windowSeconds: 5, maxDuplicate: 3, maxMentions: 5, maxEmoji: 10 };
      return sendJson(response, 200, { ok: true, config: { ...defaults, ...(all.security?.[guild.id] || {}) } }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/security/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request); const guild = getGuild(client, body.guildId);
      const alertId = String(body.alertChannelId || "");
      const alert = alertId ? await guild.channels.fetch(alertId).catch(() => null) : null;
      if (alertId && (!alert || !alert.isTextBased() || typeof alert.send !== "function")) return sendJson(response, 400, { error: "ไม่พบห้องแจ้งเตือนที่เลือก" }, allowedOrigin);
      const channelIds = Array.isArray(body.exemptChannelIds) ? body.exemptChannelIds.map(String).filter(id => /^\d{15,25}$/.test(id)).slice(0, 100) : [];
      const blockedDomains = Array.isArray(body.blockedDomains) ? body.blockedDomains.map(x => String(x).toLowerCase().trim()).filter(x => /^[a-z0-9.-]{1,253}$/.test(x)).slice(0, 100) : [];
      const config = { enabled: body.enabled === true, antiSpam: body.antiSpam !== false, antiLink: body.antiLink !== false, blockDiscordInvites: body.blockDiscordInvites !== false, blockShortLinks: body.blockShortLinks !== false, blockSuspiciousLinks: body.blockSuspiciousLinks !== false, blockAllLinks: body.blockAllLinks === true, dmNotice: body.dmNotice !== false, alertChannelId: alertId, exemptChannelIds: channelIds, blockedDomains, maxMessages: Math.max(2, Math.min(30, Number(body.maxMessages) || 5)), windowSeconds: Math.max(2, Math.min(60, Number(body.windowSeconds) || 5)), maxDuplicate: Math.max(2, Math.min(15, Number(body.maxDuplicate) || 3)), maxMentions: Math.max(1, Math.min(20, Number(body.maxMentions) || 5)), maxEmoji: Math.max(1, Math.min(50, Number(body.maxEmoji) || 10)), updatedAt: new Date().toISOString() };
      const all = readDashboardSettings(); all.security ||= {}; all.security[guild.id] = config; writeDashboardSettings(all);
      const me = await guild.members.fetchMe();
      const missingManageMessages = [...guild.channels.cache.values()].filter(ch => ch.isTextBased() && ch.permissionsFor(me)?.has("ViewChannel") && !ch.permissionsFor(me)?.has("ManageMessages")).map(ch => ch.name).slice(0, 30);
      return sendJson(response, 200, { ok: true, config, missingManageMessages, message: "บันทึกการตั้งค่า ON KING SECURITY แล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/arthur-security/config") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId")); const all = readDashboardSettings();
      return sendJson(response, 200, { ok: true, config: all.arthurSecurity?.[guild.id] || { reportChannelId: "" } }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/arthur-security/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request); const guild = getGuild(client, body.guildId);
      const id = String(body.reportChannelId || "");
      const ch = id ? await guild.channels.fetch(id).catch(() => null) : null;
      if (id && (!ch || !ch.isTextBased() || typeof ch.send !== "function")) return sendJson(response, 400, { error: "ไม่พบห้องรายงานที่เลือก" }, allowedOrigin);
      const all = readDashboardSettings(); all.arthurSecurity ||= {}; all.arthurSecurity[guild.id] = { reportChannelId: id, updatedAt: new Date().toISOString() }; writeDashboardSettings(all);
      return sendJson(response, 200, { ok: true, config: all.arthurSecurity[guild.id], message: "บันทึกห้องรายงาน Arthur Security แล้ว" }, allowedOrigin);
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/arthur-security/report") {
      const actorDiscord = await getDiscordLinkedUser(request);
      const guildId = String(requestUrl.searchParams.get("guildId") || "");
      const visibleGuild = actorDiscord.guilds.find(g => g.id === guildId);
      if (!visibleGuild || (!visibleGuild.owner && (BigInt(visibleGuild.permissions || "0") & 0x28n) === 0n)) return sendJson(response, 403, { error: "ต้องเป็นเจ้าของเซิร์ฟเวอร์หรือมีสิทธิ์ Manage Server/Administrator" }, allowedOrigin);
      const guild = getGuild(client, guildId);
      const report = await buildArthurSecurityReport(guild);
      delete report.reportChannelObject;
      return sendJson(response, 200, { ok: true, report }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/arthur-security/report") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      const actorDiscord = await getDiscordLinkedUser(request);
      const visibleGuild = actorDiscord.guilds.find(g => g.id === guild.id);
      if (!visibleGuild || (!visibleGuild.owner && (BigInt(visibleGuild.permissions || "0") & 0x28n) === 0n)) return sendJson(response, 403, { error: "ต้องเป็นเจ้าของเซิร์ฟเวอร์หรือมีสิทธิ์ Manage Server/Administrator" }, allowedOrigin);
      const report = await buildArthurSecurityReport(guild);
      const sent = await sendArthurSecurityReport(guild, report);
      delete report.reportChannelObject;
      return sendJson(response, 200, { ok: true, report, messageId: sent.id, message: "ส่งรายงานความปลอดภัยเข้า Discord แล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/gang-role-map") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId")); const all = readDashboardSettings();
      return sendJson(response, 200, { ok: true, roles: all.gangRoles?.[guild.id] || {} }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/gang-role-map") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request); const guild = getGuild(client, body.guildId);
      const gangId = String(body.gangId || ""), roleName = String(body.roleName || "").trim().slice(0, 100);
      if (!/^[0-9a-f-]{36}$/i.test(gangId) || !roleName) return sendJson(response, 400, { error: "ข้อมูลแก๊งค์ไม่ถูกต้อง" }, allowedOrigin);
      const me = await guild.members.fetchMe(); if (!me.permissions.has("ManageRoles")) return sendJson(response, 403, { error: "บอทยังไม่มีสิทธิ์ Manage Roles" }, allowedOrigin);
      const all = readDashboardSettings(); all.gangRoles ||= {}; all.gangRoles[guild.id] ||= {};
      let roleId = all.gangRoles[guild.id][gangId]?.role_id;
      let role = roleId ? await guild.roles.fetch(roleId).catch(() => null) : null;
      if (!role) role = await guild.roles.create({ name: roleName, reason: "ON KING gang role sync" });
      all.gangRoles[guild.id][gangId] = { role_id: role.id, role_name: role.name, updatedAt: new Date().toISOString() }; writeDashboardSettings(all);
      return sendJson(response, 200, { ok: true, role: all.gangRoles[guild.id][gangId], message: "สร้าง/เชื่อมยศ Discord สำหรับแก๊งค์แล้ว" }, allowedOrigin);
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/gang-default-guild") {
      const all = readDashboardSettings(); return sendJson(response, 200, { ok: true, guildId: all.gangDefaultGuildId || "" }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/gang-default-guild") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request); const guild = getGuild(client, body.guildId);
      const all = readDashboardSettings(); all.gangDefaultGuildId = guild.id; writeDashboardSettings(all);
      return sendJson(response, 200, { ok: true, guildId: guild.id, message: "กำหนดเซิร์ฟเวอร์หลักสำหรับซิงก์แก๊งค์แล้ว" }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/gang-member-sync") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request); const guild = getGuild(client, body.guildId);
      const gangId = String(body.gangId || ""), userId = String(body.userId || ""), action = String(body.action || "");
      if (!/^[0-9a-f-]{36}$/i.test(gangId) || !/^[0-9a-f-]{36}$/i.test(userId) || !["add", "remove"].includes(action)) return sendJson(response, 400, { error: "ข้อมูลสมาชิกหรือแก๊งค์ไม่ถูกต้อง" }, allowedOrigin);
      const all = readDashboardSettings(); const roleId = all.gangRoles?.[guild.id]?.[gangId]?.role_id;
      if (!roleId) return sendJson(response, 404, { error: "ยังไม่ได้สร้างยศ Discord สำหรับแก๊งค์นี้" }, allowedOrigin);
      const url = new URL(SUPABASE_URL + "/rest/v1/discord_members");
      url.searchParams.set("select", "discord_user_id"); url.searchParams.set("linked_user_id", "eq." + userId); url.searchParams.set("guild_id", "eq." + guild.id); url.searchParams.set("is_in_guild", "eq.true"); url.searchParams.set("limit", "1");
      const linked = await fetch(url, { headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + actor.accessToken } });
      if (!linked.ok) return sendJson(response, 502, { error: "อ่านข้อมูลบัญชี Discord ที่เชื่อมไว้ไม่สำเร็จ" }, allowedOrigin);
      const rows = await linked.json(); const discordId = rows[0]?.discord_user_id;
      if (!discordId) return sendJson(response, 404, { error: "สมาชิกยังไม่ได้เชื่อม Discord หรือไม่พบในเซิร์ฟเวอร์นี้" }, allowedOrigin);
      const member = await guild.members.fetch(discordId).catch(() => null);
      if (!member) return sendJson(response, 404, { error: "ไม่พบสมาชิกในเซิร์ฟเวอร์ Discord" }, allowedOrigin);
      const role = await guild.roles.fetch(roleId).catch(() => null);
      if (!role) return sendJson(response, 404, { error: "ไม่พบยศ Discord ที่เชื่อมไว้" }, allowedOrigin);
      if (action === "add") await member.roles.add(role, "ON KING gang membership sync");
      else if (member.roles.cache.has(role.id)) await member.roles.remove(role, "ON KING gang membership sync");
      return sendJson(response, 200, { ok: true, message: action === "add" ? "ซิงก์ยศแก๊งค์ให้สมาชิกแล้ว" : "นำยศแก๊งค์ออกจากสมาชิกแล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/voice-channels") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter(channel => channel.isVoiceBased() && channel.type === 2)
        .map(channel => ({ id: channel.id, name: channel.name, type: channel.type, parentId: channel.parentId || null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return sendJson(response, 200, { ok: true, channels }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/voice-presence/config") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      const channelId = getPermanentVoiceChannelId(guild.id);
      const connection = getPermanentVoiceConnection(guild.id);
      return sendJson(response, 200, {
        ok: true,
        config: {
          channelId,
          connected: Boolean(connection && connection.state && connection.state.status === "ready"),
          muted: Boolean(connection && connection.joinConfig && connection.joinConfig.selfMute)
        }
      }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/voice-presence/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      if (!client.isReady()) return sendJson(response, 503, { error: "บอทยังเชื่อมต่อ Discord ไม่สำเร็จ" }, allowedOrigin);
      const channel = await setPermanentVoiceChannel(client, guild.id, String(body.channelId || ""));
      return sendJson(response, 200, {
        ok: true,
        message: "บันทึกและเชื่อมต่อห้องเสียงประจำแล้ว",
        config: {
          channelId: channel.id,
          connected: Boolean(getPermanentVoiceConnection(guild.id) && getPermanentVoiceConnection(guild.id).state.status === "ready"),
          muted: Boolean(getPermanentVoiceConnection(guild.id)?.joinConfig?.selfMute)
        }
      }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/voice-presence/mute") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      if (typeof body.muted !== "boolean") return sendJson(response, 400, { error: "กรุณาระบุสถานะไมค์ที่ต้องการ" }, allowedOrigin);
      await setPermanentVoiceMute(guild.id, body.muted);
      return sendJson(response, 200, {
        ok: true,
        message: body.muted ? "ปิดไมค์บอทแล้ว" : "เปิดไมค์บอทแล้ว"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/guild-presences") {
      const guildId = requestUrl.searchParams.get("guildId");
      const guild = getGuild(client, guildId);

      if (!client.isReady() || !client.user) {
        return sendJson(response, 503, { error: "บอทยังเชื่อมต่อ Discord ไม่สำเร็จ" }, allowedOrigin);
      }
      if (!client.options.intents.has(GatewayIntentBits.GuildPresences)) {
        return sendJson(response, 200, {
          available: false,
          message: "บอทยังไม่ได้เปิด GuildPresences ในโค้ด หรือยังไม่ได้ Restart บอท"
        }, allowedOrigin);
      }

      try {
        const cached = presenceCache.get(guild.id);
        let members;
        let updatedAt;
        if (cached && Date.now() - cached.cachedAt < PRESENCE_CACHE_TTL_MS) {
          members = cached.members;
          updatedAt = cached.updatedAt;
        } else {
          members = await guild.members.fetch({ withPresences: true });
          updatedAt = new Date().toISOString();
          presenceCache.set(guild.id, { members, updatedAt, cachedAt: Date.now() });
        }

        const counts = { online: 0, idle: 0, dnd: 0, offline: 0 };
        for (const member of members.values()) {
          const status = member.presence?.status || "offline";
          if (status === "online") counts.online += 1;
          else if (status === "idle") counts.idle += 1;
          else if (status === "dnd") counts.dnd += 1;
          else counts.offline += 1;
        }

        return sendJson(response, 200, {
          available: true,
          guildId: guild.id,
          total: members.size,
          onlineNow: counts.online + counts.idle + counts.dnd,
          counts,
          updatedAt
        }, allowedOrigin);
      } catch (error) {
        console.error("ON KING guild presence fetch failed:", error.message);
        return sendJson(response, 200, {
          available: false,
          message: "ดึงสถานะสมาชิกจาก Discord ไม่สำเร็จ: " + (error.message || "Unknown error")
        }, allowedOrigin);
      }
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/presence") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      if (!client.user || !client.isReady()) return sendJson(response, 503, { error: "บอทยังเชื่อมต่อ Discord ไม่สำเร็จ" }, allowedOrigin);

      const statuses = ["online", "idle", "dnd", "invisible"];
      const types = { watching: 3, playing: 0, listening: 2, competing: 5 };
      const status = statuses.includes(String(body.status || "").toLowerCase()) ? String(body.status).toLowerCase() : "online";
      const typeName = String(body.type || "watching").toLowerCase();
      const activityType = Object.prototype.hasOwnProperty.call(types, typeName) ? types[typeName] : types.watching;
      const activity = String(body.activity || body.name || "ON KING COMMUNITY").trim().slice(0, 128);
      client.user.setPresence({
        status,
        activities: activity ? [{ name: activity, type: activityType }] : []
      });
      return sendJson(response, 200, { ok: true, status, activity, type: typeName, message: "บันทึกสถานะบอทเรียบร้อยแล้ว" }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/message") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      if (!client.isReady()) return sendJson(response, 503, { error: "บอทยังเชื่อมต่อ Discord ไม่สำเร็จ" }, allowedOrigin);
      const guild = getGuild(client, body.guildId);
      const channel = await guild.channels.fetch(String(body.channelId || "")).catch(() => null);
      const message = String(body.message || body.content || "").trim();
      if (!channel || channel.guildId !== guild.id || !channel.isTextBased() || typeof channel.send !== "function") {
        return sendJson(response, 400, { error: "ไม่พบห้องข้อความที่เลือก" }, allowedOrigin);
      }
      if (!message || message.length > 2000) {
        return sendJson(response, 400, { error: "ข้อความต้องมี 1–2,000 ตัวอักษร" }, allowedOrigin);
      }
      const sent = await channel.send({ content: message, allowedMentions: { parse: [] } });
      return sendJson(response, 200, {
        ok: true, messageId: sent.id, channelId: channel.id, guildId: guild.id,
        message: "ส่งข้อความผ่าน ON KING BOT เรียบร้อยแล้ว"
      }, allowedOrigin);
    }

    return sendJson(response, 404, { error: "ไม่พบ API endpoint นี้" }, allowedOrigin);
  } catch (error) {
    const status = Number(error.status) || 500;
    if (status >= 500) console.error("ON KING Dashboard API:", error.message);
    return sendJson(response, status, { error: error.message || "เกิดข้อผิดพลาดใน Dashboard API" }, allowedOrigin);
  }
}

function startDashboardApi(client) {
  const server = http.createServer((request, response) => {
    handleRequest(request, response, client).catch(error => {
      console.error("Dashboard API request failed:", error.message);
      if (!response.headersSent) sendJson(response, 500, { error: "เกิดข้อผิดพลาดภายใน Dashboard API" });
      else response.end();
    });
  });
  server.on("error", error => console.error("เริ่ม ON KING Dashboard API ไม่สำเร็จ:", error.message));
  server.listen(PORT, "0.0.0.0", () => {
    console.log("ON KING Dashboard API listening on 0.0.0.0:" + PORT);
  });
  const arthurSecurityTimer = setInterval(async () => {
    const all = readDashboardSettings();
    const configured = Object.entries(all.arthurSecurity || {}).filter(([, config]) => config?.reportChannelId);
    for (const [guildId] of configured) {
      try {
        const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
        if (!guild) continue;
        const report = await buildArthurSecurityReport(guild);
        await sendArthurSecurityReport(guild, report);
      } catch (error) {
        console.error("[ARTHUR SECURITY] Scheduled report failed for guild " + guildId + ":", error.message);
      }
    }
  }, 60 * 60 * 1000);
  arthurSecurityTimer.unref?.();
  console.log("[ARTHUR SECURITY] Automatic report schedule enabled: every 60 minutes.");
  return server;
}

module.exports = { startDashboardApi };
