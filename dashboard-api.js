"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");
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

async function getAuthenticatedUser(request) {
  if (!SUPABASE_KEY) { const e = new Error("ยังไม่ได้ตั้งค่า Supabase publishable/anon key บน Hostrix"); e.status = 503; throw e; }
  const match = String(request.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match) { const e = new Error("กรุณาเข้าสู่ระบบก่อนใช้งาน"); e.status = 401; throw e; }
  const token = match[1];
  const response = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token } });
  if (!response.ok) { const e = new Error("เซสชันหมดอายุหรือไม่ถูกต้อง"); e.status = 401; throw e; }
  const user = await response.json();
  if (!user?.id) { const e = new Error("ไม่สามารถตรวจสอบบัญชีผู้ใช้ได้"); e.status = 401; throw e; }
  return { user, token };
}

async function getUserRows(pathname, token) {
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + pathname, { headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token } });
  if (!response.ok) { const e = new Error("ตรวจสอบสิทธิ์จัดการสมาชิกแก๊งค์ไม่สำเร็จ"); e.status = 403; throw e; }
  return response.json();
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
async function callGangSyncFunction(action, payload) {
  const secret = process.env.DISCORD_SYNC_SECRET || "";
  if (!secret) { const e = new Error("ยังไม่ได้ตั้งค่า DISCORD_SYNC_SECRET บนเซิร์ฟเวอร์บอท"); e.status = 503; throw e; }
  const response = await fetch(SUPABASE_URL + "/functions/v1/discord-member-sync", {
    method: "POST", headers: { "Content-Type": "application/json", "x-onking-sync-secret": secret },
    body: JSON.stringify(Object.assign({ action }, payload))
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) { const e = new Error(result.error || "บันทึกการเชื่อมยศแก๊งค์ไม่สำเร็จ"); e.status = response.status >= 400 && response.status < 500 ? response.status : 502; throw e; }
  return result;
}

async function getConfiguredGangGuildId(requested, client) {
  const requestedId = String(requested || "");
  const configured = requestedId ? null : await callGangSyncFunction("get_gang_default_guild", {});
  const guildId = requestedId || configured?.guild_id || (client.guilds.cache.size === 1 ? client.guilds.cache.first().id : "");
  if (!guildId) { const e = new Error("กรุณาเลือกเซิร์ฟเวอร์หลักสำหรับระบบแก๊งค์ใน Bot Dashboard ก่อน"); e.status = 400; throw e; }
  if (!client.guilds.cache.has(guildId)) { const e = new Error("บอทไม่ได้อยู่ในเซิร์ฟเวอร์ Discord ที่ตั้งเป็นเซิร์ฟเวอร์หลัก"); e.status = 404; throw e; }
  return guildId;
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

  if (request.method === "POST" && requestUrl.pathname === "/api/gangs/link-discord") {
    try {
      const actor = await getDiscordLinkedUser(request);
      const body = await readJson(request);
      const candidates = actor.guilds.filter(guild => client.guilds.cache.has(guild.id));
      const guildId = await getConfiguredGangGuildId(body.guildId, client);
      if (!candidates.some(guild => guild.id === guildId)) return sendJson(response, 403, { error: "บัญชี Discord นี้ไม่ได้เป็นสมาชิกของเซิร์ฟเวอร์หลักที่ตั้งค่าไว้" }, allowedOrigin);
      if (!candidates.some(guild => guild.id === guildId)) return sendJson(response, 403, { error: "บัญชี Discord นี้ไม่ได้เป็นสมาชิกของเซิร์ฟเวอร์ที่เลือก" }, allowedOrigin);
      enforceMutationLimit(request, actor.user.id);
      const linked = await callGangSyncFunction("link_discord_account", { guild_id: guildId, discord_user_id: actor.discordMe.id, user_id: actor.user.id });
      return sendJson(response, 200, { ok: true, guildId, discordUserId: actor.discordMe.id, message: "เชื่อมบัญชี Discord กับสมาชิก ON KING ในเซิร์ฟเวอร์เรียบร้อยแล้ว" }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message || "เชื่อมบัญชี Discord ไม่สำเร็จ" }, allowedOrigin); }
  }
  if (request.method === "POST" && requestUrl.pathname === "/api/gangs/member-role") {
    try {
      const actor = await getAuthenticatedUser(request);
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = await getConfiguredGangGuildId(body.guildId, client);
      const gangId = String(body.gangId || "");
      const userId = String(body.userId || "");
      const memberAction = String(body.action || "");
      if (!guildId) return sendJson(response, 400, { error: "กรุณาเลือกเซิร์ฟเวอร์ Discord ใน Dashboard ก่อน (บอทอยู่หลายเซิร์ฟเวอร์)" }, allowedOrigin);
      if (!/^\d{15,22}$/.test(guildId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gangId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) || !["add", "remove"].includes(memberAction)) return sendJson(response, 400, { error: "ข้อมูลการซิงก์สมาชิกแก๊งค์ไม่ถูกต้อง" }, allowedOrigin);
      const roleRows = await getUserRows("user_roles?user_id=eq." + actor.user.id + "&select=role", actor.token);
      const isAdmin = roleRows.some(row => ["owner", "admin"].includes(String(row.role || "").toLowerCase()));
      if (!isAdmin) {
        const managerRows = await getUserRows("gang_members?gang_id=eq." + gangId + "&user_id=eq." + actor.user.id + "&select=gang_role", actor.token);
        if (!managerRows.some(row => ["leader", "deputy"].includes(String(row.gang_role || "").toLowerCase()))) return sendJson(response, 403, { error: "เฉพาะ Owner/Admin หรือหัวหน้า/รองหัวหน้าแก๊งค์นี้เท่านั้น" }, allowedOrigin);
      }
      const resolved = await callGangSyncFunction("resolve_gang_member", { guild_id: guildId, gang_id: gangId, user_id: userId, member_action: memberAction });
      const map = await callGangSyncFunction("get_gang_role_map", { guild_id: guildId });
      const mapping = map.roles?.[gangId];
      if (!mapping?.role_id) return sendJson(response, 409, { error: "ยังไม่มีการเชื่อมยศ Discord ของแก๊งค์นี้ กรุณาให้ Owner สร้างยศจากหน้า Admin ก่อน" }, allowedOrigin);
      const guild = getGuild(client, guildId);
      if (!guild.members.me?.permissions.has("ManageRoles")) return sendJson(response, 403, { error: "บอทต้องมีสิทธิ์ Manage Roles ก่อน" }, allowedOrigin);
      const role = await guild.roles.fetch(String(mapping.role_id)).catch(() => null);
      if (!role || !role.editable) return sendJson(response, 409, { error: "ยศแก๊งค์หายไปหรืออยู่สูงกว่ายศบอท กรุณาปรับลำดับยศบอท" }, allowedOrigin);
      const member = await guild.members.fetch(String(resolved.discord_user_id)).catch(() => null);
      if (!member) return sendJson(response, 404, { error: "ไม่พบสมาชิก Discord ที่เชื่อมบัญชีกับเว็บไซต์นี้" }, allowedOrigin);
      if (memberAction === "add") await member.roles.add(role, "ซิงก์สมาชิกแก๊งค์จากเว็บไซต์ ON KING");
      else await member.roles.remove(role, "ซิงก์การนำสมาชิกออกจากแก๊งค์บนเว็บไซต์ ON KING");
      return sendJson(response, 200, { ok: true, action: memberAction, guildId, gangId, userId, discordUserId: resolved.discord_user_id, roleId: role.id, roleName: role.name, message: memberAction === "add" ? "เพิ่มยศแก๊งค์ให้สมาชิกใน Discord แล้ว" : "นำยศแก๊งค์ออกจากสมาชิกใน Discord แล้ว" }, allowedOrigin);
    } catch (error) { return sendJson(response, Number(error.status) || 500, { error: error.message || "ซิงก์ยศสมาชิกไม่สำเร็จ" }, allowedOrigin); }
  }
  try {
    const actor = await getAuthenticatedAdmin(request);

    if (request.method === "POST" && requestUrl.pathname === "/api/gangs/role") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const requestedGuildId = String(body.guildId || "");
      const availableGuilds = [...client.guilds.cache.values()];
      const guildId = requestedGuildId || (availableGuilds.length === 1 ? availableGuilds[0].id : "");
      const gangId = String(body.gangId || "");
      const gangName = String(body.gangName || "").trim().slice(0, 100);
      if (!guildId) return sendJson(response, 400, { error: "กรุณาเลือกเซิร์ฟเวอร์ Discord ใน Dashboard ก่อน (บอทอยู่หลายเซิร์ฟเวอร์)" }, allowedOrigin);
      if (!guildId) return sendJson(response, 400, { error: "กรุณาเลือกเซิร์ฟเวอร์ Discord ใน Dashboard ก่อน (บอทอยู่หลายเซิร์ฟเวอร์)" }, allowedOrigin);
      if (!/^\d{15,22}$/.test(guildId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gangId) || !gangName) return sendJson(response, 400, { error: "ข้อมูลเซิร์ฟเวอร์หรือชื่อแก๊งค์ไม่ถูกต้อง" }, allowedOrigin);
      const guild = getGuild(client, guildId);
      if (!guild.members.me?.permissions.has("ManageRoles")) return sendJson(response, 403, { error: "บอทต้องมีสิทธิ์ Manage Roles ก่อนสร้างยศแก๊งค์" }, allowedOrigin);
      const mapResult = await callGangSyncFunction("get_gang_role_map", { guild_id: guildId });
      const mapped = mapResult.roles?.[gangId];
      let role = mapped?.role_id ? await guild.roles.fetch(String(mapped.role_id)).catch(() => null) : null;
      let created = false;
      if (role) { if (role.name !== gangName) role = await role.setName(gangName, "อัปเดตชื่อยศแก๊งค์จากเว็บไซต์ ON KING"); }
      else { role = await guild.roles.create({ name: gangName, color: 0xC9A34A, hoist: true, mentionable: false, reason: "สร้างยศแก๊งค์จากเว็บไซต์ ON KING" }); created = true; }
      try { await callGangSyncFunction("set_gang_role", { guild_id: guildId, gang_id: gangId, role_id: role.id, role_name: gangName }); }
      catch (error) { if (created) await role.delete("ย้อนกลับเพราะบันทึกแผนผังยศแก๊งค์ไม่สำเร็จ").catch(() => {}); throw error; }
      return sendJson(response, 200, { ok: true, guildId, gangId, roleId: role.id, roleName: role.name, created, message: created ? "สร้างยศแก๊งค์และบันทึกการเชื่อมแล้ว" : "อัปเดตยศแก๊งค์และบันทึกการเชื่อมแล้ว" }, allowedOrigin);
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/gangs/default-guild") {
      const configured = await callGangSyncFunction("get_gang_default_guild", {});
      const guilds = [...client.guilds.cache.values()].map(guild => ({ id: guild.id, name: guild.name }));
      return sendJson(response, 200, { ok: true, guildId: configured.guild_id || (guilds.length === 1 ? guilds[0].id : null), guilds }, allowedOrigin);
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/gangs/default-guild") {
      enforceMutationLimit(request, actor.user.id);
      const body = await readJson(request);
      const guildId = String(body.guildId || "");
      const guild = getGuild(client, guildId);
      await callGangSyncFunction("set_gang_default_guild", { guild_id: guild.id });
      return sendJson(response, 200, { ok: true, guildId: guild.id, message: "ตั้งค่าเซิร์ฟเวอร์หลักสำหรับระบบแก๊งค์แล้ว: " + guild.name }, allowedOrigin);
    }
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
