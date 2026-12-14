"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");
const { GatewayIntentBits } = require("discord.js");
const CARD_SETTINGS_FILE = path.join(process.cwd(), "on-king-card-settings.json");
const { buildGuildReport, getGuildConfig, setReportChannel } = require("./arthur-security");

const PORT = Number(process.env.PORT || 8080);
const SUPABASE_URL = (process.env.SUPABASE_URL || "https://alfaddeavpefqobspvxt.supabase.co").replace(/\/$/, "");
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
const DISCORD_SYNC_SECRET = process.env.DISCORD_SYNC_SECRET || "";
const MEMBER_SYNC_URL = SUPABASE_URL + "/functions/v1/discord-member-sync";

async function callMemberSync(payload) {
  if (!DISCORD_SYNC_SECRET) throw Object.assign(new Error("ยังไม่ได้ตั้ง DISCORD_SYNC_SECRET ใน Environment ของบอท"), { status: 503 });
  const response = await fetch(MEMBER_SYNC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-onking-sync-secret": DISCORD_SYNC_SECRET },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || "Discord member sync function failed"), { status: 502 });
  return result;
}
const DEFAULT_DASHBOARD_ORIGINS = ["https://onkofficial1510.netlify.app", "https://deploy-preview-3--onkofficial1510.netlify.app"];
const ALLOWED_ORIGINS = [...new Set([
  ...DEFAULT_DASHBOARD_ORIGINS,
  ...(process.env.DASHBOARD_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean)
])];
function isAllowedDashboardOrigin(origin) {
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    return parsed.origin === origin && parsed.protocol === "https:" &&
      /^deploy-preview-\d+--onkofficial1510\.netlify\.app$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}
const mutationWindows = new Map();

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
    const chunks = [];
    let totalBytes = 0;
    let rejected = false;
    request.on("data", chunk => {
      if (rejected) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.length;
      if (totalBytes > 32 * 1024) {
        rejected = true;
        chunks.length = 0;
        reject(Object.assign(new Error("คำขอมีขนาดใหญ่เกินไป"), { status: 413 }));
        request.resume();
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => {
      if (rejected) return;
      if (!totalBytes) return resolve({});
      try {
        const raw = Buffer.concat(chunks, totalBytes).toString("utf8");
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("รูปแบบ JSON ไม่ถูกต้อง"), { status: 400 }));
      }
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

async function getAuthenticatedUser(request) {
  if (!SUPABASE_KEY) throw Object.assign(new Error("ยังไม่ได้ตั้งค่า Supabase publishable/anon key บน Enzonic"), { status: 503 });
  const match = String(request.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match) throw Object.assign(new Error("กรุณาเข้าสู่ระบบก่อนใช้งาน"), { status: 401 });
  const token = match[1];
  const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token }
  });
  if (!response.ok) throw Object.assign(new Error("เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่"), { status: 401 });
  const user = await response.json();
  if (!user?.id) throw Object.assign(new Error("ไม่สามารถตรวจสอบบัญชีผู้ใช้ได้"), { status: 401 });
  return { user, token };
}

async function getAuthenticatedAdmin(request) {
  if (!SUPABASE_KEY) {
    const error = new Error("ยังไม่ได้ตั้งค่า Supabase publishable/anon key บน Enzonic");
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
  return { user, role };
}

async function getDiscordLinkedUser(request) {
  if (!SUPABASE_KEY) { const e = new Error("ยังไม่ได้ตั้งค่า Supabase publishable/anon key บน Enzonic"); e.status = 503; throw e; }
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
async function requireDiscordGuildManager(request, client, guildId) {
  const actor = await getDiscordLinkedUser(request);
  const guild = actor.guilds.find(item => item.id === String(guildId));
  if (!guild) { const e = new Error("บัญชี Discord นี้ไม่ได้อยู่ในเซิร์ฟเวอร์ที่เลือก"); e.status = 403; throw e; }
  const permissions = BigInt(String(guild.permissions || "0"));
  const isManager = guild.owner === true || (permissions & 8n) === 8n || (permissions & 32n) === 32n;
  if (!isManager) { const e = new Error("ต้องเป็นเจ้าของเซิร์ฟเวอร์หรือมีสิทธิ์ Administrator / Manage Server"); e.status = 403; throw e; }
  const botGuild = client.guilds.cache.get(String(guildId));
  if (!botGuild) { const e = new Error("ยังไม่พบ ON KING BOT ในเซิร์ฟเวอร์นี้ กรุณาเพิ่มบอทก่อน"); e.status = 404; throw e; }
  return { ...actor, botGuild };
}
async function requireDiscordGuildOwner(request, client, guildId) {
  const actor = await getDiscordLinkedUser(request);
  const guild = actor.guilds.find(item => item.id === String(guildId));
  if (!guild || guild.owner !== true) { const e = new Error("เฉพาะเจ้าของเซิร์ฟเวอร์ Discord เท่านั้นที่แต่งการ์ดของเซิร์ฟเวอร์นี้ได้"); e.status = 403; throw e; }
  const botGuild = client.guilds.cache.get(String(guildId));
  if (!botGuild) { const e = new Error("ยังไม่พบ ON KING BOT ในเซิร์ฟเวอร์นี้ กรุณาเพิ่มบอทก่อน"); e.status = 404; throw e; }
  return { ...actor, botGuild };
}
function readAllCardSettings() {
  try { const value = JSON.parse(fs.readFileSync(CARD_SETTINGS_FILE, "utf8")); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}
function sanitizeCardSettings(input) {
  const allowedText = ["coupleTitle","coupleMessage","coupleFooter","divorceTitle","divorceMessage","divorceFooter"];
  const out = {};
  for (const key of allowedText) if (input[key] !== undefined) out[key] = String(input[key]).trim().slice(0, key.endsWith("Title") ? 48 : 100);
  const allowedColors = ["accent","coupleBackground1","coupleBackground2","divorceBackground1","divorceBackground2"];
  for (const key of allowedColors) if (input[key] !== undefined && /^#[0-9a-f]{6}$/i.test(String(input[key]))) out[key] = String(input[key]);
  const storageHost = new URL(SUPABASE_URL).hostname;
  for (const key of ["coupleBackgroundImageUrl", "divorceBackgroundImageUrl"]) {
    if (input[key] === undefined) continue;
    const value = String(input[key] || "").trim();
    if (!value) { out[key] = ""; continue; }
    let parsed;
    try { parsed = new URL(value); } catch { const e = new Error("URL ภาพการ์ดไม่ถูกต้อง"); e.status = 400; throw e; }
    if (value.length > 2048 || parsed.protocol !== "https:" || parsed.hostname !== storageHost || parsed.search || parsed.hash || !parsed.pathname.startsWith("/storage/v1/object/public/Site-Assets/cupid-cards/")) {
      const e = new Error("ภาพการ์ดต้องเป็นไฟล์ที่อัปโหลดไว้ใน Site-Assets/cupid-cards เท่านั้น"); e.status = 400; throw e;
    }
    out[key] = parsed.toString();
  }
  const bounds = {
    avatarLeftX: [80, 420], avatarRightX: [1000, 1290], avatarTop: [40, 180], avatarSize: [120, 300],
    titleY: [90, 220], messageY: [300, 410], dateY: [370, 460], nameY: [330, 450], footerY: [440, 505]
  };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    if (input[key] !== undefined && Number.isFinite(Number(input[key]))) out[key] = Math.max(min, Math.min(max, Math.round(Number(input[key]))));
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

async function handleRequest(request, response, client, arthurAI, onKingSecurity, cupid, sweetMatchDashboard, voicePresence, adminLogs) {
  const requestUrl = new URL(request.url, "http://localhost");
  const origin = request.headers.origin || "";
  const allowedOrigin = origin && isAllowedDashboardOrigin(origin) ? origin : "";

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
      const owned = actor.guilds.filter(guild => guild.owner === true && client.guilds.cache.has(guild.id))
        .map(guild => ({ id: guild.id, name: guild.name, icon: guild.icon, memberCount: guild.approximate_member_count || null }));
      return sendJson(response, 200, { ok: true, guilds: owned }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/link-discord-account") {
    const body = await readJson(request);
    const guildId = String(body.guildId || "");
    const onKingGuildId = String(process.env.ONKING_GUILD_ID || "1551361241321312278");
    if (guildId !== onKingGuildId) return sendJson(response, 400, { error: "ไม่อนุญาตให้เชื่อมบัญชีกับเซิร์ฟเวอร์นี้" }, allowedOrigin);
    const actor = await getDiscordLinkedUser(request);
    if (!actor.guilds.some(guild => guild.id === guildId)) {
      return sendJson(response, 403, { error: "บัญชี Discord นี้ยังไม่ได้เข้าร่วมเซิร์ฟเวอร์ ON KING" }, allowedOrigin);
    }
    enforceMutationLimit(request, actor.user.id);
    const linked = await callMemberSync({
      action: "link_discord_account",
      guild_id: guildId,
      discord_user_id: String(actor.discordMe.id),
      user_id: String(actor.user.id)
    });
    if (linked?.ok !== true) return sendJson(response, 502, { error: linked?.error || "เชื่อมบัญชี Discord กับรายชื่อสมาชิกไม่สำเร็จ" }, allowedOrigin);
    return sendJson(response, 200, {
      ok: true, linked: true, guildId, discordUserId: String(actor.discordMe.id),
      message: "เชื่อมบัญชี Discord กับสมาชิก ON KING สำเร็จ"
    }, allowedOrigin);
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/card-settings") {
    try {
      const guildId = requestUrl.searchParams.get("guildId");
      await requireDiscordGuildOwner(request, client, guildId);
      const settings = readAllCardSettings()[guildId] || {};
      return sendJson(response, 200, { ok: true, settings }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
  }
  if (request.method === "POST" && requestUrl.pathname === "/api/card-settings") {
    try {
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const actor = await requireDiscordGuildOwner(request, client, guildId);
      enforceMutationLimit(request, actor.user.id);
      const settings = readAllCardSettings();
      settings[guildId] = { ...(settings[guildId] || {}), ...sanitizeCardSettings(body.settings || {}), updatedAt: new Date().toISOString() };
      saveAllCardSettings(settings);
      return sendJson(response, 200, { ok: true, settings: settings[guildId], message: "บันทึกธีมและตำแหน่งการ์ดของเซิร์ฟเวอร์นี้เรียบร้อยแล้ว" }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
  }

  try {
    if (request.method === "POST" && requestUrl.pathname === "/api/arthur-ai/chat") {
    const { user } = await getAuthenticatedUser(request);
    enforceMutationLimit(request, user.id);
    const body = await readJson(request);
    const defaultGuild = await callMemberSync({ action: "get_gang_default_guild" });
    const guildId = String(defaultGuild.guild_id || "");
    if (!guildId) return sendJson(response, 409, { error: "ทีมงานยังไม่ได้กำหนดเซิร์ฟเวอร์หลักสำหรับ Arthur AI" }, allowedOrigin);
    getGuild(client, guildId);
    if (!arthurAI?.chat) return sendJson(response, 503, { error: "Arthur AI service is not ready" }, allowedOrigin);
    const result = await arthurAI.chat(guildId, user.id, body.message);
    return sendJson(response, 200, { ok: true, ...result }, allowedOrigin);
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/member/link-discord") {
    const { user } = await getAuthenticatedUser(request);
    enforceMutationLimit(request, user.id);
    const identities = Array.isArray(user.identities) ? user.identities : [];
    const discordIdentity = identities.find(identity => identity.provider === "discord");
    const discordUserId = [
      discordIdentity?.id,
      discordIdentity?.identity_data?.sub,
      discordIdentity?.identity_data?.provider_id,
      discordIdentity?.identity_data?.id
    ].map(value => String(value || "")).find(value => /^\d{15,22}$/.test(value));
    if (!discordUserId) {
      return sendJson(response, 409, { error: "กรุณาเชื่อมบัญชี Discord กับบัญชีเว็บไซต์นี้ก่อน โดยใช้ปุ่มเชื่อมบัญชี Discord ในหน้าโปรไฟล์" }, allowedOrigin);
    }
    const defaultGuild = await callMemberSync({ action: "get_gang_default_guild" });
    const guildId = String(defaultGuild.guild_id || "");
    if (!guildId) return sendJson(response, 409, { error: "ทีมงานยังไม่ได้กำหนดเซิร์ฟเวอร์หลักสำหรับเชื่อมบัญชี Discord" }, allowedOrigin);
    const guild = getGuild(client, guildId);
    const member = await guild.members.fetch(discordUserId).catch(() => null);
    if (!member) return sendJson(response, 404, { error: "บัญชี Discord นี้ยังไม่ได้เป็นสมาชิกในเซิร์ฟเวอร์ ON KING หลัก" }, allowedOrigin);
    const linked = await callMemberSync({
      action: "link_discord_account",
      guild_id: guildId,
      discord_user_id: discordUserId,
      user_id: user.id
    });
    return sendJson(response, 200, {
      ok: true,
      linked: true,
      guildId,
      discordUserId,
      message: "เชื่อมบัญชีเว็บไซต์กับ Discord และซิงก์ข้อมูลสมาชิกแล้ว"
    }, allowedOrigin);
  }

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

    if (request.method === "GET" && requestUrl.pathname === "/api/guild-presences") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      const hasPresenceIntent = client.options.intents.has(GatewayIntentBits.GuildPresences);
      if (!hasPresenceIntent) {
        return sendJson(response, 200, {
          ok: true,
          available: false,
          requiresPresenceIntent: true,
          message: "ต้องเปิด Presence Intent ใน Discord Developer Portal และเปิด GuildPresences ในโค้ดบอทก่อน"
        }, allowedOrigin);
      }

      try {
        await guild.members.fetch({ withPresences: true });
      } catch (error) {
        return sendJson(response, 503, {
          ok: false,
          available: false,
          message: "ดึง Presence จาก Discord ไม่สำเร็จ: " + String(error.message || error).slice(0, 180)
        }, allowedOrigin);
      }

      const counts = { online: 0, idle: 0, dnd: 0, offline: 0 };
      for (const presence of guild.presences.cache.values()) {
        if (presence.status === "online") counts.online += 1;
        else if (presence.status === "idle") counts.idle += 1;
        else if (presence.status === "dnd") counts.dnd += 1;
      }
      const total = Number(guild.memberCount || guild.members.cache.size || 0);
      counts.offline = Math.max(0, total - counts.online - counts.idle - counts.dnd);
      return sendJson(response, 200, {
        ok: true,
        available: true,
        onlineNow: counts.online + counts.idle + counts.dnd,
        total,
        counts,
        updatedAt: new Date().toISOString()
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/arthur-ai/config") {
      const guildId = requestUrl.searchParams.get("guildId");
      getGuild(client, guildId);
      if (!arthurAI || typeof arthurAI.getStatus !== "function") {
        return sendJson(response, 503, { error: "Arthur AI service is not ready" }, allowedOrigin);
      }
      return sendJson(response, 200, { ok: true, config: arthurAI.getStatus(guildId) }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/arthur-ai/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const guild = getGuild(client, guildId);
      const channelId = String(body.channelId || "");
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel || channel.guildId !== guild.id || ![0, 5].includes(channel.type) || typeof channel.send !== "function") {
        return sendJson(response, 400, { error: "กรุณาเลือกห้องข้อความในเซิร์ฟเวอร์นี้" }, allowedOrigin);
      }
      const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
      const permissions = botMember ? channel.permissionsFor(botMember) : null;
      if (!permissions?.has(["ViewChannel", "SendMessages", "ReadMessageHistory"])) {
        return sendJson(response, 400, { error: "ON KING BOT ต้องมีสิทธิ์ View Channel, Send Messages และ Read Message History ในห้องนี้" }, allowedOrigin);
      }
      if (!arthurAI || typeof arthurAI.setChannel !== "function") {
        return sendJson(response, 503, { error: "Arthur AI service is not ready" }, allowedOrigin);
      }
      const savedChannelId = arthurAI.setChannel(channel.id, guild.id);
      return sendJson(response, 200, {
        ok: true,
        channelId: savedChannelId,
        config: arthurAI.getStatus(guild.id),
        message: "บันทึกห้อง ARTHUR AI สำหรับเซิร์ฟเวอร์นี้แล้ว"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/admin-logs/config") {
      const guildId = requestUrl.searchParams.get("guildId");
      getGuild(client, guildId);
      if (!adminLogs?.getConfig) return sendJson(response, 503, { error: "Admin Logs service is not ready" }, allowedOrigin);
      const guild = getGuild(client, guildId);
      const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
      return sendJson(response, 200, {
        ok: true,
        config: adminLogs.getConfig(guildId),
        auditLogAccess: Boolean(botMember?.permissions?.has("ViewAuditLog"))
      }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/admin-logs/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const guild = getGuild(client, guildId);
      const voiceChannelId = String(body.voiceChannelId || "");
      const messageChannelId = String(body.messageChannelId || "");
      const enabled = body.enabled !== false;
      if (enabled && (!voiceChannelId || !messageChannelId || voiceChannelId === messageChannelId)) {
        return sendJson(response, 400, { error: "กรุณาเลือกห้องประวัติสมาชิกและประวัติแอดมินแยกกัน" }, allowedOrigin);
      }
      const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
      for (const channelId of [voiceChannelId, messageChannelId].filter(Boolean)) {
        const channel = await guild.channels.fetch(channelId).catch(() => null);
        if (!channel || channel.guildId !== guild.id || ![0, 5].includes(channel.type) || typeof channel.send !== "function") {
          return sendJson(response, 400, { error: "กรุณาเลือกห้องข้อความสำหรับบันทึก Log ในเซิร์ฟเวอร์นี้" }, allowedOrigin);
        }
        const everyoneCanView = channel.permissionsFor(guild.roles.everyone)?.has("ViewChannel");
        const botCanSend = botMember && channel.permissionsFor(botMember)?.has(["ViewChannel", "SendMessages"]);
        const unsafeRoleAccess = [...(channel.permissionOverwrites?.cache?.values() || [])].some(overwrite => {
          if (overwrite.type !== 0 || overwrite.id === guild.roles.everyone.id || !overwrite.allow.has("ViewChannel")) return false;
          const role = guild.roles.cache.get(overwrite.id);
          return !role || (!role.permissions.has("Administrator") && !role.permissions.has("ManageGuild"));
        });
        const unsafeMemberAccess = [...(channel.permissionOverwrites?.cache?.values() || [])].some(overwrite =>
          overwrite.type === 1 && overwrite.id !== client.user?.id && overwrite.id !== guild.ownerId && overwrite.allow.has("ViewChannel")
        );
        if (everyoneCanView !== false || unsafeRoleAccess || unsafeMemberAccess) {
          return sendJson(response, 400, { error: "ห้องประวัติทั้งสองห้องต้องเป็นห้องส่วนตัวที่เห็นได้เฉพาะ Owner, Admin/Manage Server และบอท" }, allowedOrigin);
        }
        if (!botCanSend) return sendJson(response, 400, { error: "ON KING BOT ต้องมี View Channel และ Send Messages ในห้อง Log" }, allowedOrigin);
      }
      if (!adminLogs?.setConfig) return sendJson(response, 503, { error: "Admin Logs service is not ready" }, allowedOrigin);
      const config = adminLogs.setConfig(guildId, { enabled, voiceChannelId, messageChannelId });
      return sendJson(response, 200, {
        ok: true,
        config,
        auditLogAccess: Boolean(botMember?.permissions?.has("ViewAuditLog")),
        message: "บันทึกห้องประวัติสมาชิกและประวัติแอดมินแล้ว"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/voice-channels") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter(channel => channel.type === 2)
        .map(channel => ({ id: channel.id, name: channel.name, parentId: channel.parentId || null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return sendJson(response, 200, { ok: true, channels }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/voice-presence/config") {
      const guildId = requestUrl.searchParams.get("guildId");
      getGuild(client, guildId);
      if (!voicePresence?.getPermanentVoiceChannelId) return sendJson(response, 503, { error: "Voice Presence service is not ready" }, allowedOrigin);
      const connection = voicePresence.getPermanentVoiceConnection(guildId);
      return sendJson(response, 200, {
        ok: true,
        config: {
          channelId: voicePresence.getPermanentVoiceChannelId(guildId) || "",
          connected: Boolean(connection),
          muted: connection ? Boolean(connection.joinConfig.selfMute) : true
        }
      }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/voice-presence/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      getGuild(client, guildId);
      if (!voicePresence?.setPermanentVoiceChannel) return sendJson(response, 503, { error: "Voice Presence service is not ready" }, allowedOrigin);
      const channel = await voicePresence.setPermanentVoiceChannel(client, guildId, String(body.channelId || ""));
      const connection = voicePresence.getPermanentVoiceConnection(guildId);
      return sendJson(response, 200, {
        ok: true,
        config: {
          channelId: channel.id,
          connected: Boolean(connection),
          muted: connection ? Boolean(connection.joinConfig.selfMute) : true
        },
        message: "บันทึกและเชื่อมต่อห้องเสียงประจำของ ON KING BOT แล้ว"
      }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/voice-presence/mute") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      getGuild(client, guildId);
      if (typeof body.muted !== "boolean" || !voicePresence?.setPermanentVoiceMute) {
        return sendJson(response, 400, { error: "กรุณาระบุสถานะ mute เป็น true หรือ false" }, allowedOrigin);
      }
      await voicePresence.setPermanentVoiceMute(guildId, body.muted);
      return sendJson(response, 200, { ok: true, muted: body.muted, message: body.muted ? "ปิดไมค์บอทแล้ว" : "เปิดไมค์บอทแล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/gang-default-guild") {
      const result = await callMemberSync({ action: "get_gang_default_guild" });
      return sendJson(response, 200, { ok: true, guildId: result.guild_id || null }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/gang-default-guild") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      getGuild(client, guildId);
      const result = await callMemberSync({ action: "set_gang_default_guild", guild_id: guildId });
      return sendJson(response, 200, { ok: true, guildId: result.guild_id, message: "กำหนดเซิร์ฟเวอร์หลักสำหรับ Gang Sync แล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/gang-role-map") {
      const guildId = requestUrl.searchParams.get("guildId");
      getGuild(client, guildId);
      const result = await callMemberSync({ action: "get_gang_role_map", guild_id: guildId });
      return sendJson(response, 200, { ok: true, roles: result.roles || {} }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/gang-role-map") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const gangId = String(body.gangId || "");
      const roleName = String(body.roleName || "").trim().slice(0, 100);
      const guild = getGuild(client, guildId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gangId)) {
        return sendJson(response, 400, { error: "รหัสแก๊งค์ไม่ถูกต้อง" }, allowedOrigin);
      }
      if (!roleName || ["owner", "admin", "administrator", "everyone", "@everyone"].includes(roleName.toLowerCase())) {
        return sendJson(response, 400, { error: "ชื่อแก๊งค์ว่างหรือเป็นชื่อยศสงวน Owner/Admin" }, allowedOrigin);
      }
      const mappings = await callMemberSync({ action: "get_gang_role_map", guild_id: guildId });
      const existingMap = mappings.roles?.[gangId];
      const botMember = guild.members.me || await guild.members.fetchMe();
      let role = existingMap?.role_id ? await guild.roles.fetch(String(existingMap.role_id)).catch(() => null) : null;
      let created = false;
      if (role) {
        if (role.managed || role.id === guild.id || role.permissions.bitfield !== 0n) {
          return sendJson(response, 409, { error: "ยศที่ผูกกับแก๊งค์นี้มีสิทธิ์พิเศษหรือถูกจัดการอยู่ จึงไม่แก้ไขเพื่อป้องกัน Owner/Admin" }, allowedOrigin);
        }
        if (role.position >= botMember.roles.highest.position) {
          return sendJson(response, 403, { error: "กรุณาย้ายยศสูงสุดของ ON KING BOT ให้อยู่เหนือยศแก๊งค์ก่อน" }, allowedOrigin);
        }
        if (role.name !== roleName) role = await role.edit({ name: roleName, color: 0xD4AF37, reason: "ON KING gang role mapping" });
      } else {
        role = await guild.roles.create({
          name: roleName,
          color: 0xD4AF37,
          permissions: [],
          mentionable: false,
          hoist: false,
          reason: "ON KING gang role mapping"
        });
        created = true;
      }
      try {
        await callMemberSync({ action: "set_gang_role", guild_id: guildId, gang_id: gangId, role_id: role.id, role_name: role.name });
      } catch (error) {
        if (created) await role.delete("Rollback: failed to save ON KING gang role mapping").catch(() => {});
        throw error;
      }
      return sendJson(response, 200, {
        ok: true,
        gangId,
        role: { id: role.id, name: role.name, color: role.hexColor },
        message: "สร้าง/อัปเดตยศ Discord สำหรับแก๊งค์แล้ว โดยไม่เปลี่ยนสิทธิ์ Owner/Admin"
      }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/gang-member-sync") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const gangId = String(body.gangId || "");
      const userId = String(body.userId || "");
      const action = String(body.action || "");
      const guild = getGuild(client, guildId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gangId) ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) ||
          !["add", "remove"].includes(action)) {
        return sendJson(response, 400, { error: "ข้อมูลสมาชิกแก๊งค์ไม่ถูกต้อง" }, allowedOrigin);
      }
      const mappings = await callMemberSync({ action: "get_gang_role_map", guild_id: guildId });
      const mappedRole = mappings.roles?.[gangId]?.role_id;
      if (!mappedRole) return sendJson(response, 404, { error: "แก๊งค์นี้ยังไม่ได้สร้าง/ผูกยศ Discord ใน Dashboard" }, allowedOrigin);
      const role = await guild.roles.fetch(String(mappedRole)).catch(() => null);
      if (!role || role.managed || role.id === guild.id || role.permissions.bitfield !== 0n) {
        return sendJson(response, 409, { error: "ไม่พบยศแก๊งค์ที่ปลอดภัยใน Discord กรุณาสร้าง/ผูกยศใหม่" }, allowedOrigin);
      }
      const botMember = guild.members.me || await guild.members.fetchMe();
      if (role.position >= botMember.roles.highest.position) return sendJson(response, 403, { error: "ยศ ON KING BOT ต้องอยู่สูงกว่ายศแก๊งค์" }, allowedOrigin);
      const resolved = await callMemberSync({
        action: "resolve_gang_member", guild_id: guildId, gang_id: gangId, user_id: userId, member_action: action
      });
      const member = await guild.members.fetch(String(resolved.discord_user_id)).catch(() => null);
      if (!member) return sendJson(response, 404, { error: "ไม่พบสมาชิกที่เชื่อมบัญชี Discord ในเซิร์ฟเวอร์นี้" }, allowedOrigin);
      if (action === "add" && !member.roles.cache.has(role.id)) await member.roles.add(role, "ON KING website gang membership sync");
      if (action === "remove" && member.roles.cache.has(role.id)) await member.roles.remove(role, "ON KING website gang membership sync");
      return sendJson(response, 200, {
        ok: true,
        action,
        discordUserId: member.id,
        roleId: role.id,
        message: action === "add" ? "เพิ่มยศแก๊งค์ให้สมาชิกแล้ว" : "นำยศแก๊งค์ออกจากสมาชิกแล้ว"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/config-channels") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter(channel => channel.type === 0 || channel.type === 4)
        .map(channel => ({ id: channel.id, name: channel.name, type: channel.type, parentId: channel.parentId || null }))
        .sort((a, b) => a.type - b.type || a.name.localeCompare(b.name));
      return sendJson(response, 200, { ok: true, channels }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/sweet-match/config") {
      const guildId = requestUrl.searchParams.get("guildId");
      getGuild(client, guildId);
      if (!sweetMatchDashboard?.getConfig) return sendJson(response, 503, { error: "Sweet Match service is not ready" }, allowedOrigin);
      return sendJson(response, 200, { ok: true, config: sweetMatchDashboard.getConfig(guildId) }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/sweet-match/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      getGuild(client, guildId);
      if (!sweetMatchDashboard?.setConfig) return sendJson(response, 503, { error: "Sweet Match service is not ready" }, allowedOrigin);
      const config = await sweetMatchDashboard.setConfig(guildId, body.panelChannelId, body.categoryChannelId);
      return sendJson(response, 200, {
        ok: true,
        config,
        message: config.panelPosted ? "บันทึกการตั้งค่า Sweet Match และส่งแผงปุ่มแล้ว" : "บันทึกการตั้งค่า Sweet Match แล้ว"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/cupid/config") {
      const guildId = requestUrl.searchParams.get("guildId");
      getGuild(client, guildId);
      if (!cupid || typeof cupid.getGuildSettings !== "function") {
        return sendJson(response, 503, { error: "CUPID service is not ready" }, allowedOrigin);
      }
      return sendJson(response, 200, { ok: true, config: cupid.getGuildSettings(guildId) }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/cupid/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      getGuild(client, guildId);
      if (!cupid || typeof cupid.configureGuild !== "function") {
        return sendJson(response, 503, { error: "CUPID service is not ready" }, allowedOrigin);
      }
      const result = await cupid.configureGuild(guildId, body.channels || {});
      return sendJson(response, 200, {
        ok: true,
        config: result.settings,
        panelsPosted: result.panelsPosted,
        message: result.panelsPosted
          ? "บันทึกการตั้งค่า CUPID และส่งแผงปุ่มแล้ว"
          : "บันทึกการตั้งค่า CUPID แล้ว แต่ส่งแผงปุ่มไม่ครบ กรุณาตรวจสอบสิทธิ์ห้อง"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/security/config") {
      const guildId = requestUrl.searchParams.get("guildId");
      getGuild(client, guildId);
      if (!onKingSecurity || typeof onKingSecurity.getConfig !== "function") {
        return sendJson(response, 503, { error: "ON KING Security service is not ready" }, allowedOrigin);
      }
      return sendJson(response, 200, { ok: true, config: onKingSecurity.getConfig(guildId) }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/security/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const guild = getGuild(client, guildId);
      const alertChannelId = String(body.alertChannelId || "");
      if (body.enabled !== false && !alertChannelId) {
        return sendJson(response, 400, { error: "กรุณาเลือกห้องแจ้งเตือนส่วนตัวก่อนเปิด ON KING SECURITY" }, allowedOrigin);
      }
      if (alertChannelId) {
        const channel = await guild.channels.fetch(alertChannelId).catch(() => null);
        if (!channel || channel.guildId !== guild.id || !channel.isTextBased() || typeof channel.send !== "function") {
          return sendJson(response, 400, { error: "กรุณาเลือกห้องแจ้งเตือนข้อความในเซิร์ฟเวอร์นี้" }, allowedOrigin);
        }
        const everyoneCanView = channel.permissionsFor(guild.roles.everyone)?.has("ViewChannel");
        const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
        const botCanSend = botMember && channel.permissionsFor(botMember)?.has(["ViewChannel", "SendMessages"]);
        const unsafeRoleAccess = [...channel.permissionOverwrites.cache.values()].some(overwrite => {
          if (overwrite.type !== 0 || overwrite.id === guild.roles.everyone.id || !overwrite.allow.has("ViewChannel")) return false;
          const role = guild.roles.cache.get(overwrite.id);
          return !role || (!role.permissions.has("Administrator") && !role.permissions.has("ManageGuild"));
        });
        const unsafeMemberAccess = [...channel.permissionOverwrites.cache.values()].some(overwrite =>
          overwrite.type === 1 && overwrite.id !== client.user?.id && overwrite.id !== guild.ownerId && overwrite.allow.has("ViewChannel")
        );
        if (everyoneCanView !== false || unsafeRoleAccess || unsafeMemberAccess) {
          return sendJson(response, 400, { error: "ห้องแจ้งเตือนต้องเป็นห้องส่วนตัวที่เห็นได้เฉพาะ Owner, Admin/Manage Server และบอท" }, allowedOrigin);
        }
        if (!botCanSend) {
          return sendJson(response, 400, { error: "ON KING BOT ต้องมีสิทธิ์ View Channel และ Send Messages ในห้องแจ้งเตือน" }, allowedOrigin);
        }
      }
      const exemptions = Array.isArray(body.exemptChannelIds) ? body.exemptChannelIds : [];
      for (const channelId of exemptions) {
        const channel = await guild.channels.fetch(String(channelId)).catch(() => null);
        if (!channel || channel.guildId !== guild.id) {
          return sendJson(response, 400, { error: "รายการห้องยกเว้นมีห้องที่ไม่อยู่ในเซิร์ฟเวอร์นี้" }, allowedOrigin);
        }
      }
      if (!onKingSecurity || typeof onKingSecurity.setConfig !== "function") {
        return sendJson(response, 503, { error: "ON KING Security service is not ready" }, allowedOrigin);
      }
      const config = onKingSecurity.setConfig(guildId, body);
      const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
      const missingManageMessages = [...guild.channels.cache.values()]
        .filter(channel => channel.isTextBased() && typeof channel.permissionsFor === "function" &&
          !config.exemptChannelIds.includes(channel.id) && (!botMember || !channel.permissionsFor(botMember)?.has("ManageMessages")))
        .map(channel => channel.name).slice(0, 20);
      return sendJson(response, 200, {
        ok: true,
        config,
        missingManageMessages,
        message: "บันทึกการตั้งค่า ON KING SECURITY สำหรับเซิร์ฟเวอร์นี้แล้ว"
      }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/arthur-security/report") {
      const guildId = requestUrl.searchParams.get("guildId");
      const access = await requireDiscordGuildManager(request, client, guildId);
      await access.botGuild.channels.fetch().catch(() => null);
      const report = buildGuildReport(access.botGuild);
      return sendJson(response, 200, { ok: true, report }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/arthur-security/config") {
      const guildId = requestUrl.searchParams.get("guildId");
      await requireDiscordGuildManager(request, client, guildId);
      return sendJson(response, 200, { ok: true, config: getGuildConfig(guildId) }, allowedOrigin);
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/arthur-security/config") {
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const access = await requireDiscordGuildManager(request, client, guildId);
      enforceMutationLimit(request, access.user.id);
      const channelId = String(body.reportChannelId || "");
      if (channelId) {
        const channel = await access.botGuild.channels.fetch(channelId).catch(() => null);
        if (!channel || channel.guildId !== access.botGuild.id || !channel.isTextBased() || typeof channel.send !== "function") {
          return sendJson(response, 400, { error: "กรุณาเลือกห้องข้อความในเซิร์ฟเวอร์นี้" }, allowedOrigin);
        }
        const everyoneCanView = channel.permissionsFor(access.botGuild.roles.everyone)?.has("ViewChannel");
        const botCanSend = channel.permissionsFor(access.botGuild.members.me)?.has("SendMessages");
        if (everyoneCanView !== false) {
          return sendJson(response, 400, { error: "ห้องรายงานต้องเป็นห้องส่วนตัวที่ @everyone มองไม่เห็น" }, allowedOrigin);
        }
        const unsafeRoleAccess = [...channel.permissionOverwrites.cache.values()].some(overwrite => {
          if (overwrite.type !== 0 || overwrite.id === access.botGuild.roles.everyone.id || !overwrite.allow.has("ViewChannel")) return false;
          const role = access.botGuild.roles.cache.get(overwrite.id);
          return !role || (!role.permissions.has("Administrator") && !role.permissions.has("ManageGuild"));
        });
        const unsafeMemberAccess = [...channel.permissionOverwrites.cache.values()].some(overwrite =>
          overwrite.type === 1 && overwrite.id !== client.user.id && overwrite.id !== access.botGuild.ownerId && overwrite.allow.has("ViewChannel")
        );
        if (unsafeRoleAccess || unsafeMemberAccess) {
          return sendJson(response, 400, { error: "ห้องรายงานต้องให้เห็นได้เฉพาะ Owner, Admin/Manage Server และตัวบอทเท่านั้น" }, allowedOrigin);
        }
        if (!botCanSend) {
          return sendJson(response, 400, { error: "ON KING BOT ไม่มีสิทธิ์ Send Messages ในห้องนี้" }, allowedOrigin);
        }
      }
      const config = setReportChannel(guildId, channelId);
      return sendJson(response, 200, { ok: true, config, message: "บันทึกห้องรายงาน Arthur Security แล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/channels") {
      const guild = getGuild(client, requestUrl.searchParams.get("guildId"));
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter(channel => (channel.type === 0 || channel.type === 5) && typeof channel.send === "function")
        .map(channel => ({ id: channel.id, name: channel.name, type: channel.type, parentId: channel.parentId || null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return sendJson(response, 200, { ok: true, channels }, allowedOrigin);
    }

    // Read-only Supabase connectivity check. Does not read or modify application rows.
    if (request.method === "GET" && requestUrl.pathname === "/api/system/connection-check") {
      const checkEndpoint = async (name, endpoint) => {
        const startedAt = Date.now();
        try {
          const result = await fetch(endpoint, {
            method: "GET",
            headers: { apikey: SUPABASE_KEY },
            signal: AbortSignal.timeout(8000)
          });
          return {
            name,
            status: result.ok ? "connected" : "unavailable",
            httpStatus: result.status,
            responseTimeMs: Date.now() - startedAt
          };
        } catch (error) {
          return {
            name,
            status: "unavailable",
            httpStatus: null,
            responseTimeMs: Date.now() - startedAt,
            reason: error.name === "TimeoutError" || error.name === "AbortError" ? "timeout" : "network_error"
          };
        }
      };

      const checks = await Promise.all([
        checkEndpoint("Supabase Auth", SUPABASE_URL + "/auth/v1/health"),
        checkEndpoint("Supabase Database API", SUPABASE_URL + "/rest/v1/")
      ]);
      const connected = checks.every(check => check.status === "connected");
      return sendJson(response, connected ? 200 : 503, {
        ok: connected,
        status: connected ? "connected" : "degraded",
        checkedAt: new Date().toISOString(),
        checks
      }, allowedOrigin);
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

function startDashboardApi(client, arthurAI, onKingSecurity, cupid, sweetMatchDashboard, voicePresence, adminLogs) {
  const server = http.createServer((request, response) => {
    handleRequest(request, response, client, arthurAI, onKingSecurity, cupid, sweetMatchDashboard, voicePresence, adminLogs).catch(error => {
      console.error("Dashboard API request failed:", error.message);
      if (!response.headersSent) sendJson(response, 500, { error: "เกิดข้อผิดพลาดภายใน Dashboard API" });
      else response.end();
    });
  });
  server.on("error", error => console.error("เริ่ม ON KING Dashboard API ไม่สำเร็จ:", error.message));
  server.listen(PORT, "0.0.0.0", () => {
    console.log("ON KING Dashboard API listening on 0.0.0.0:" + PORT);
  });
  return server;
}

module.exports = { startDashboardApi };
