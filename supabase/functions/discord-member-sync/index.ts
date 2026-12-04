import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-onking-sync-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getSecretKey(): string | null {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    try {
      const parsed = JSON.parse(keys);
      if (parsed.default) return parsed.default;
    } catch {
      // Use the legacy key below when the new key set is unavailable.
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const expectedSecret = Deno.env.get("DISCORD_SYNC_SECRET");
  if (!expectedSecret) return json({ error: "Server secret is not configured" }, 503);

  const providedSecret = req.headers.get("x-onking-sync-secret") ?? "";
  if (providedSecret.length !== expectedSecret.length || providedSecret !== expectedSecret) {
    return json({ error: "Unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = getSecretKey();
  if (!supabaseUrl || !serviceKey) return json({ error: "Supabase server credentials unavailable" }, 500);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  if (body?.action === "get_gang_default_guild") {
    const headers: Record<string, string> = { apikey: serviceKey };
    if (!serviceKey.startsWith("sb_secret_")) headers["Authorization"] = "Bearer " + serviceKey;
    const read = await fetch(supabaseUrl + "/rest/v1/site_settings?key=eq.discord_gang_default_guild&select=value", { headers });
    if (!read.ok) return json({ error: "Could not read default Discord guild" }, 502);
    const rows = await read.json();
    const guildId = rows?.[0]?.value?.guild_id;
    return json({ ok: true, guild_id: typeof guildId === "string" ? guildId : null });
  }

  if (body?.action === "set_gang_default_guild") {
    if (typeof body.guild_id !== "string" || !/^\d{15,22}$/.test(body.guild_id)) return json({ error: "Invalid default Discord guild" }, 400);
    const headers: Record<string, string> = { apikey: serviceKey, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" };
    if (!serviceKey.startsWith("sb_secret_")) headers["Authorization"] = "Bearer " + serviceKey;
    const write = await fetch(supabaseUrl + "/rest/v1/site_settings?on_conflict=key", { method: "POST", headers, body: JSON.stringify({ key: "discord_gang_default_guild", value: { guild_id: body.guild_id }, updated_at: new Date().toISOString() }) });
    if (!write.ok) return json({ error: "Could not save default Discord guild" }, 502);
    return json({ ok: true, guild_id: body.guild_id });
  }
  if (body?.action === "get_gang_role_map") {
    if (typeof body.guild_id !== "string" || !/^\d{15,22}$/.test(body.guild_id)) return json({ error: "Valid guild_id is required" }, 400);
    const headers: Record<string, string> = { apikey: serviceKey };
    if (!serviceKey.startsWith("sb_secret_")) headers["Authorization"] = "Bearer " + serviceKey;
    const prefix = "discord_gang_role:" + body.guild_id + ":";
    const read = await fetch(supabaseUrl + "/rest/v1/site_settings?key=like." + encodeURIComponent(prefix) + "*&select=key,value", { headers });
    if (!read.ok) return json({ error: "Could not read gang role map" }, 502);
    const records = await read.json();
    const roles: Record<string, unknown> = {};
    for (const row of records) { if (typeof row.key === "string" && row.key.startsWith(prefix)) roles[row.key.slice(prefix.length)] = row.value; }
    return json({ ok: true, roles });
  }

  if (body?.action === "set_gang_role") {
    if (typeof body.guild_id !== "string" || !/^\d{15,22}$/.test(body.guild_id) || typeof body.gang_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.gang_id) || typeof body.role_id !== "string" || !/^\d{15,22}$/.test(body.role_id) || typeof body.role_name !== "string" || !body.role_name.trim()) return json({ error: "Invalid gang role mapping" }, 400);
    const headers: Record<string, string> = { apikey: serviceKey };
    if (!serviceKey.startsWith("sb_secret_")) headers["Authorization"] = "Bearer " + serviceKey;
    const key = "discord_gang_role:" + body.guild_id + ":" + body.gang_id;
    const write = await fetch(supabaseUrl + "/rest/v1/site_settings?on_conflict=key", { method: "POST", headers: { ...headers, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ key, value: { role_id: body.role_id, role_name: body.role_name.trim().slice(0, 100), updated_at: new Date().toISOString() }, updated_at: new Date().toISOString() }) });
    if (!write.ok) { const details = await write.text(); console.error("Gang role map save failed:", write.status, details.slice(0, 300)); return json({ error: "Could not save gang role map" }, 502); }
    return json({ ok: true, guild_id: body.guild_id, gang_id: body.gang_id, role_id: body.role_id });
  }

  const dbHeaders: Record<string, string> = { apikey: serviceKey, "Content-Type": "application/json" };
  if (!serviceKey.startsWith("sb_secret_")) dbHeaders["Authorization"] = "Bearer " + serviceKey;

  if (body?.action === "link_discord_account") {
    if (typeof body.guild_id !== "string" || !/^\d{15,22}$/.test(body.guild_id) || typeof body.discord_user_id !== "string" || !/^\d{15,22}$/.test(body.discord_user_id) || typeof body.user_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.user_id)) return json({ error: "Invalid account link payload" }, 400);
    const url = supabaseUrl + "/rest/v1/discord_members?discord_user_id=eq." + body.discord_user_id + "&guild_id=eq." + body.guild_id;
    const update = await fetch(url, { method: "PATCH", headers: { ...dbHeaders, Prefer: "return=representation" }, body: JSON.stringify({ linked_user_id: body.user_id, last_synced_at: new Date().toISOString() }) });
    if (!update.ok) return json({ error: "Could not link Discord account" }, 502);
    const rows = await update.json();
    if (!Array.isArray(rows) || !rows.length) return json({ error: "Discord member snapshot not found; sync the server members first" }, 404);
    return json({ ok: true, linked: true, guild_id: body.guild_id, discord_user_id: body.discord_user_id });
  }

  if (body?.action === "resolve_gang_member") {
    if (typeof body.guild_id !== "string" || !/^\d{15,22}$/.test(body.guild_id) || typeof body.gang_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.gang_id) || typeof body.user_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.user_id) || !["add", "remove"].includes(body.member_action)) return json({ error: "Invalid gang member lookup" }, 400);
    const memberUrl = supabaseUrl + "/rest/v1/gang_members?gang_id=eq." + body.gang_id + "&user_id=eq." + body.user_id + "&select=gang_role";
    const memberResponse = await fetch(memberUrl, { headers: dbHeaders });
    if (!memberResponse.ok) return json({ error: "Could not verify website gang membership" }, 502);
    const memberships = await memberResponse.json();
    if (body.member_action === "add" && (!Array.isArray(memberships) || !memberships.length)) return json({ error: "Website membership must be saved before Discord role sync" }, 409);
    if (body.member_action === "remove" && Array.isArray(memberships) && memberships.length) return json({ error: "Website membership has not been removed yet" }, 409);
    const discordUrl = supabaseUrl + "/rest/v1/discord_members?guild_id=eq." + body.guild_id + "&linked_user_id=eq." + body.user_id + "&is_in_guild=eq.true&select=discord_user_id";
    const discordResponse = await fetch(discordUrl, { headers: dbHeaders });
    if (!discordResponse.ok) return json({ error: "Could not resolve linked Discord member" }, 502);
    const linked = await discordResponse.json();
    if (!Array.isArray(linked) || !linked.length) return json({ error: "This member has not linked their Discord account to this server" }, 404);
    return json({ ok: true, discord_user_id: linked[0].discord_user_id, member_action: body.member_action });
  }

  if (body?.action === "sync_gang_member") {
    if (typeof body.guild_id !== "string" || !/^\d{15,22}$/.test(body.guild_id) || typeof body.discord_user_id !== "string" || !/^\d{15,22}$/.test(body.discord_user_id) || !Array.isArray(body.role_ids)) return json({ error: "Invalid Discord gang sync payload" }, 400);
    const prefix = "discord_gang_role:" + body.guild_id + ":";
    const mapResponse = await fetch(supabaseUrl + "/rest/v1/site_settings?key=like." + encodeURIComponent(prefix) + "*&select=key,value", { headers: dbHeaders });
    if (!mapResponse.ok) return json({ error: "Could not load Discord gang role mappings" }, 502);
    const mapRows = await mapResponse.json();
    const linkedResponse = await fetch(supabaseUrl + "/rest/v1/discord_members?guild_id=eq." + body.guild_id + "&discord_user_id=eq." + body.discord_user_id + "&select=linked_user_id", { headers: dbHeaders });
    if (!linkedResponse.ok) return json({ error: "Could not resolve Discord account link" }, 502);
    const linkedRows = await linkedResponse.json();
    const userId = linkedRows?.[0]?.linked_user_id;
    if (!userId) return json({ ok: true, skipped: true, reason: "account_not_linked" });
    const roleIds = new Set(body.role_ids.filter((v: unknown) => typeof v === "string"));
    const changes: Array<{ gang_id: string; action: string }> = [];
    for (const row of mapRows) {
      if (typeof row.key !== "string" || !row.key.startsWith(prefix) || !row.value?.role_id) continue;
      const gangId = row.key.slice(prefix.length);
      const hasRole = roleIds.has(String(row.value.role_id));
      const memberUrl = supabaseUrl + "/rest/v1/gang_members?gang_id=eq." + gangId + "&user_id=eq." + userId + "&select=id,gang_role";
      const currentResponse = await fetch(memberUrl, { headers: dbHeaders });
      if (!currentResponse.ok) continue;
      const currentRows = await currentResponse.json();
      const current = Array.isArray(currentRows) ? currentRows[0] : null;
      if (hasRole && !current) {
        const add = await fetch(supabaseUrl + "/rest/v1/gang_members", { method: "POST", headers: { ...dbHeaders, Prefer: "return=minimal" }, body: JSON.stringify({ gang_id: gangId, user_id: userId, gang_role: "member" }) });
        if (add.ok) changes.push({ gang_id: gangId, action: "added" });
      } else if (!hasRole && current?.gang_role === "member") {
        const remove = await fetch(supabaseUrl + "/rest/v1/gang_members?id=eq." + current.id, { method: "DELETE", headers: dbHeaders });
        if (remove.ok) changes.push({ gang_id: gangId, action: "removed" });
      }
    }
    return json({ ok: true, linked_user_id: userId, changes });
  }

    if (!body || typeof body.guild_id !== "string" || !Array.isArray(body.members)) {
    return json({ error: "guild_id and members[] are required" }, 400);
  }
  if (body.members.length < 1 || body.members.length > 500) {
    return json({ error: "Each batch must contain 1 to 500 members" }, 400);
  }

  const now = new Date().toISOString();
  const rows = [];
  for (const m of body.members) {
    if (!m || typeof m.discord_user_id !== "string" || !/^\d{15,22}$/.test(m.discord_user_id)) {
      return json({ error: "Invalid Discord user ID in batch" }, 400);
    }
    if (typeof m.username !== "string" || typeof m.display_name !== "string") {
      return json({ error: "username and display_name are required" }, 400);
    }
    rows.push({
      discord_user_id: m.discord_user_id,
      guild_id: body.guild_id,
      username: m.username.slice(0, 100),
      global_name: typeof m.global_name === "string" ? m.global_name.slice(0, 100) : null,
      display_name: m.display_name.slice(0, 100),
      nickname: typeof m.nickname === "string" ? m.nickname.slice(0, 100) : null,
      avatar_url: typeof m.avatar_url === "string" && m.avatar_url.startsWith("https://") ? m.avatar_url.slice(0, 500) : null,
      is_bot: Boolean(m.is_bot),
      is_in_guild: m.is_in_guild !== false,
      role_ids: Array.isArray(m.role_ids) ? m.role_ids.filter((v: unknown) => typeof v === "string").slice(0, 100) : [],
      roles: Array.isArray(m.roles) ? m.roles.slice(0, 100).map((r: any) => ({
        id: String(r.id ?? "").slice(0, 30),
        name: String(r.name ?? "").slice(0, 100),
        color: typeof r.color === "string" ? r.color.slice(0, 20) : "#000000",
        position: Number.isFinite(r.position) ? r.position : 0,
        icon: typeof r.icon === "string" ? r.icon.slice(0, 500) : null,
      })) : [],
      joined_at: typeof m.joined_at === "string" ? m.joined_at : null,
      last_synced_at: now,
    });
  }

  dbHeaders["Prefer"] = "resolution=merge-duplicates,return=minimal";

  const response = await fetch(
    `${supabaseUrl}/rest/v1/discord_members?on_conflict=discord_user_id`,
    {
      method: "POST",
      headers: dbHeaders,
      body: JSON.stringify(rows),
    },
  );

  if (!response.ok) {
    const details = await response.text();
    console.error("Discord member upsert failed:", response.status, details.slice(0, 500));
    return json({ error: "Database upsert failed", status: response.status }, 502);
  }

  return json({ ok: true, received: rows.length, synced_at: now });
});