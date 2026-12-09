"use strict";

const http = require("node:http");
const { GatewayIntentBits } = require("discord.js");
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
const DEFAULT_DASHBOARD_ORIGINS = ["https://onking1510u.netlify.app"];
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
  return { user, role };
}

async function getDiscordLinkedUser(request) {
  if (!SUPABASE_KEY) { const e = new Error("ยังไม่ได้ตั้งค่า Supabase publishable/anon key บน Hostrix"); e.status = 503; throw e; }
  const match = String(request.headers.authorization || "").match(/^Bearer\\s+(.+)$/i);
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
function isSnowflake(value) { return /^\\d{15,25}$/.test(String(value || "")); }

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
      const owned = actor.guilds.filter(guild => guild.owner === true && client.guilds.cache.has(guild.id))
        .map(guild => ({ id: guild.id, name: guild.name, icon: guild.icon, memberCount: guild.approximate_member_count || null }));
      return sendJson(response, 200, { ok: true, guilds: owned }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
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
      return sendJson(response, 200, { ok: true, settings: settings[guildId], message: "บันทึกธีมการ์ดของเซิร์ฟเวอร์นี้เรียบร้อยแล้ว" }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message }, allowedOrigin); }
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
      const file = path.join(process.cwd(), "sweet-match-config.json");
      let all = {};
      try { all = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
      return sendJson(response, 200, { ok: true, config: all[guild.id] || {} }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/sweet-match/config") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guild = getGuild(client, body.guildId);
      const file = path.join(process.cwd(), "sweet-match-config.json");
      let all = {};
      try { all = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
      const panel = String(body.panelChannelId || "");
      const category = String(body.categoryChannelId || "");
      const panelChannel = panel ? await guild.channels.fetch(panel).catch(() => null) : null;
      const categoryChannel = category ? await guild.channels.fetch(category).catch(() => null) : null;
      if (!panelChannel || panelChannel.type !== 0 || !categoryChannel || categoryChannel.type !== 4) return sendJson(response, 400, { error: "กรุณาเลือกห้องข้อความและหมวดหมู่ห้องเสียงให้ถูกต้อง" }, allowedOrigin);
      const me = await guild.members.fetchMe();
      if (!panelChannel.permissionsFor(me)?.has(["ViewChannel", "SendMessages", "EmbedLinks"]) || !categoryChannel.permissionsFor(me)?.has(["ViewChannel", "ManageChannels", "MoveMembers"])) return sendJson(response, 403, { error: "บอทยังไม่มีสิทธิ์ที่จำเป็นในห้องหรือหมวดหมู่ที่เลือก" }, allowedOrigin);
      all[guild.id] = { ...(all[guild.id] || {}), panelChannelId: panel, categoryChannelId: category };
      const temp = file + ".tmp"; fs.writeFileSync(temp, JSON.stringify(all, null, 2)); fs.renameSync(temp, file);
      return sendJson(response, 200, { ok: true, config: all[guild.id], message: "บันทึกการตั้งค่า Sweet Match แล้ว" }, allowedOrigin);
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
      return sendJson(response, 200, { ok: true, config, message: "บันทึกการตั้งค่า CUPID แล้ว" }, allowedOrigin);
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
  return server;
}

module.exports = { startDashboardApi };
