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

  if (body?.action === "get_gang_role_map") {
    if (typeof body.guild_id !== "string" || !/^\\d{15,22}$/.test(body.guild_id)) return json({ error: "Valid guild_id is required" }, 400);
    const headers: Record<string, string> = { apikey: serviceKey };
    if (!serviceKey.startsWith("sb_secret_")) headers["Authorization"] = "Bearer " + serviceKey;
    const read = await fetch(supabaseUrl + "/rest/v1/site_settings?key=eq.discord_gang_role_map&select=value", { headers });
    if (!read.ok) return json({ error: "Could not read gang role map" }, 502);
    const records = await read.json();
    const all = records?.[0]?.value && typeof records[0].value === "object" ? records[0].value : {};
    const roles = all[body.guild_id] && typeof all[body.guild_id] === "object" ? all[body.guild_id] : {};
    return json({ ok: true, roles });
  }

  if (body?.action === "set_gang_role") {
    if (typeof body.guild_id !== "string" || !/^\\d{15,22}$/.test(body.guild_id) || typeof body.gang_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.gang_id) || typeof body.role_id !== "string" || !/^\\d{15,22}$/.test(body.role_id) || typeof body.role_name !== "string" || !body.role_name.trim()) return json({ error: "Invalid gang role mapping" }, 400);
    const headers: Record<string, string> = { apikey: serviceKey };
    if (!serviceKey.startsWith("sb_secret_")) headers["Authorization"] = "Bearer " + serviceKey;
    const read = await fetch(supabaseUrl + "/rest/v1/site_settings?key=eq.discord_gang_role_map&select=value", { headers });
    if (!read.ok) return json({ error: "Could not read gang role map" }, 502);
    const records = await read.json();
    const all = records?.[0]?.value && typeof records[0].value === "object" ? records[0].value : {};
    const guildRoles = all[body.guild_id] && typeof all[body.guild_id] === "object" ? all[body.guild_id] : {};
    guildRoles[body.gang_id] = { role_id: body.role_id, role_name: body.role_name.trim().slice(0, 100), updated_at: new Date().toISOString() };
    all[body.guild_id] = guildRoles;
    const write = await fetch(supabaseUrl + "/rest/v1/site_settings?on_conflict=key", { method: "POST", headers: { ...headers, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ key: "discord_gang_role_map", value: all, updated_at: new Date().toISOString() }) });
    if (!write.ok) { const details = await write.text(); console.error("Gang role map save failed:", write.status, details.slice(0, 300)); return json({ error: "Could not save gang role map" }, 502); }
    return json({ ok: true, guild_id: body.guild_id, gang_id: body.gang_id, role_id: body.role_id });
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

  const dbHeaders: Record<string, string> = {
    "apikey": serviceKey,
    "Content-Type": "application/json",
    "Prefer": "resolution=merge-duplicates,return=minimal",
  };
  if (!serviceKey.startsWith("sb_secret_")) {
    dbHeaders["Authorization"] = `Bearer ${serviceKey}`;
  }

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