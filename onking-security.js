"use strict";
const fs = require("node:fs");
const path = require("node:path");

const CONFIG_PATH = path.join(process.cwd(), "on-king-security-config.json");
const recentActivity = new Map();
const recentAction = new Map();

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { guilds: parsed.guilds && typeof parsed.guilds === "object" ? parsed.guilds : {} };
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[ON KING SECURITY] อ่านการตั้งค่าไม่สำเร็จ:", error.message);
  }
  return { guilds: {} };
}

function saveStore(store) {
  const temp = CONFIG_PATH + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(temp, CONFIG_PATH);
}

function defaults() {
  return {
    enabled: true,
    antiSpam: true,
    antiLink: true,
    blockDiscordInvites: true,
    blockShortLinks: true,
    blockSuspiciousLinks: true,
    blockAllLinks: false,
    alertChannelId: "",
    lastAlertMessageId: "",
    exemptChannelIds: [],
    blockedDomains: [],
    maxMessages: 5,
    windowSeconds: 5,
    maxDuplicate: 3,
    maxMentions: 5,
    maxEmoji: 10,
    dmNotice: true
  };
}

function cleanDomain(value) {
  return String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0].slice(0, 253);
}

function inspectUrl(rawUrl, config) {
  const cleaned = String(rawUrl || "").replace(/[),.!?;:]+$/, "");
  let url;
  try { url = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : "https://" + cleaned); }
  catch { return config.blockSuspiciousLinks ? "รูปแบบ URL ผิดปกติ" : ""; }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!host) return config.blockSuspiciousLinks ? "ไม่พบชื่อโดเมน" : "";
  if (config.blockedDomains.some(domain => host === domain || host.endsWith("." + domain))) return "โดเมนอยู่ในรายการบล็อก";
  if (config.blockDiscordInvites && ((host === "discord.gg") || (host === "discord.com" && /^\/invite\//i.test(url.pathname)))) return "ลิงก์เชิญ Discord";
  const shorteners = ["bit.ly", "tinyurl.com", "t.co", "is.gd", "cutt.ly", "rebrand.ly", "rb.gy", "shorturl.at", "ow.ly", "buff.ly"];
  if (config.blockShortLinks && shorteners.some(domain => host === domain || host.endsWith("." + domain))) return "ลิงก์ย่อที่ต้องตรวจสอบ";
  if (config.blockSuspiciousLinks) {
    const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
    const officialBrandDomain = {
      discord: host === "discord.gg" || host === "discord.com" || host.endsWith(".discord.com"),
      steam: ["steampowered.com", "steamcommunity.com"].some(domain => host === domain || host.endsWith("." + domain)),
      roblox: host === "roblox.com" || host.endsWith(".roblox.com"),
      paypal: host === "paypal.com" || host.endsWith(".paypal.com"),
      google: host === "google.com" || host.endsWith(".google.com"),
      microsoft: host === "microsoft.com" || host.endsWith(".microsoft.com")
    };
    const suspiciousBrand = ["discord", "steam", "roblox", "paypal", "google", "microsoft"].some(brand =>
      host.includes(brand) && !officialBrandDomain[brand]
    );
    if (url.username || url.password) return "URL มีข้อมูลผู้ใช้แฝงในที่อยู่";
    if (host.startsWith("xn--") || host.includes(".xn--")) return "โดเมนใช้รูปแบบ Punycode";
    if (ipv4) return "URL ใช้หมายเลข IP แทนโดเมน";
    if (suspiciousBrand) return "ชื่อโดเมนอาจเลียนแบบแบรนด์ที่รู้จัก";
    if (host.length > 55 || host.split(".").length > 5) return "โครงสร้างโดเมนผิดปกติ";
  }
  return config.blockAllLinks ? "เซิร์ฟเวอร์นี้ไม่อนุญาตให้ส่งลิงก์" : "";
}

function createOnKingSecurity(client) {
  const store = readStore();

  function getConfig(guildId) {
    const saved = store.guilds[String(guildId)] || {};
    return { ...defaults(), ...saved, lastAlertMessageId: typeof saved.lastAlertMessageId === "string" ? saved.lastAlertMessageId : "", exemptChannelIds: Array.isArray(saved.exemptChannelIds) ? saved.exemptChannelIds : [], blockedDomains: Array.isArray(saved.blockedDomains) ? saved.blockedDomains : [] };
  }

  function setConfig(guildId, patch) {
    const id = String(guildId || "");
    if (!/^\d{15,25}$/.test(id)) throw new Error("Invalid Discord guild ID");
    const current = getConfig(id);
    const next = { ...current };
    for (const key of ["enabled", "antiSpam", "antiLink", "blockDiscordInvites", "blockShortLinks", "blockSuspiciousLinks", "blockAllLinks", "dmNotice"]) {
      if (typeof patch[key] === "boolean") next[key] = patch[key];
    }
    if (patch.alertChannelId !== undefined) next.alertChannelId = /^\d{15,25}$/.test(String(patch.alertChannelId || "")) ? String(patch.alertChannelId) : "";
    if (Array.isArray(patch.exemptChannelIds)) next.exemptChannelIds = [...new Set(patch.exemptChannelIds.filter(v => typeof v === "string" && /^\d{15,25}$/.test(v)))].slice(0, 100);
    if (Array.isArray(patch.blockedDomains)) next.blockedDomains = [...new Set(patch.blockedDomains.map(cleanDomain).filter(v => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)))].slice(0, 100);
    const bounds = { maxMessages: [3, 20], windowSeconds: [3, 30], maxDuplicate: [2, 10], maxMentions: [2, 20], maxEmoji: [3, 40] };
    for (const [key, [min, max]] of Object.entries(bounds)) {
      if (Number.isFinite(Number(patch[key]))) next[key] = Math.max(min, Math.min(max, Math.round(Number(patch[key]))));
    }
    store.guilds[id] = next;
    saveStore(store);
    return getConfig(id);
  }

  async function inspectMessage(message) {
    if (!message?.guild || !message.author || message.author.bot || message.webhookId || !message.content) return false;
    const guildId = message.guild.id;
    const config = getConfig(guildId);
    if (!config.enabled || !config.alertChannelId || config.exemptChannelIds.includes(message.channelId)) return false;
    const member = message.member;
    if (member?.permissions?.has(["Administrator", "ManageGuild", "ManageMessages"])) return false;

    let reason = "";
    const content = String(message.content);
    const key = guildId + ":" + message.author.id;
    if (config.antiSpam) {
      const now = Date.now();
      const record = recentActivity.get(key) || { times: [], contents: [] };
      record.times = record.times.filter(time => now - time <= config.windowSeconds * 1000);
      record.contents = record.contents.filter(item => now - item.time <= 15000);
      record.times.push(now);
      const normalized = content.toLowerCase().replace(/\s+/g, " ").trim();
      record.contents.push({ value: normalized, time: now });
      recentActivity.set(key, record);
      if (recentActivity.size > 5000) {
        for (const [oldKey, oldRecord] of recentActivity) {
          oldRecord.times = oldRecord.times.filter(time => now - time <= 30000);
          oldRecord.contents = oldRecord.contents.filter(item => now - item.time <= 30000);
          if (!oldRecord.times.length && !oldRecord.contents.length) recentActivity.delete(oldKey);
        }
      }
      if (recentAction.size > 5000) {
        for (const [oldKey, timestamp] of recentAction) {
          if (now - timestamp > 60000) recentAction.delete(oldKey);
        }
      }
      if (record.times.length >= config.maxMessages) reason = "ส่งข้อความถี่เกินกำหนด";
      const duplicates = record.contents.filter(item => item.value === normalized).length;
      if (!reason && duplicates >= config.maxDuplicate) reason = "ส่งข้อความซ้ำหลายครั้ง";
      const mentions = (message.mentions?.users?.size || 0) + (message.mentions?.roles?.size || 0);
      if (!reason && mentions > config.maxMentions) reason = "แท็กสมาชิกหรือยศจำนวนมากเกินไป";
      const emojis = (content.match(/\p{Extended_Pictographic}/gu) || []).length;
      if (!reason && emojis > config.maxEmoji) reason = "ใช้อีโมจิจำนวนมากผิดปกติ";
    }

    if (!reason && config.antiLink) {
      const links = content.match(/(?:https?:\/\/|www\.)[^\s<>()]+|(?:discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]+/gi) || [];
      for (const link of links) {
        const result = inspectUrl(link, config);
        if (result) { reason = result; break; }
      }
    }
    if (!reason) return false;

    const actionKey = key;
    const previousAction = recentAction.get(actionKey) || 0;
    const notify = Date.now() - previousAction > 15000;
    recentAction.set(actionKey, Date.now());
    const alertChannel = await message.guild.channels.fetch(config.alertChannelId).catch(() => null);
    const botMember = message.guild.members.me || await message.guild.members.fetchMe().catch(() => null);
    const everyoneCanView = alertChannel?.permissionsFor(message.guild.roles.everyone)?.has("ViewChannel");
    const unsafeRoleAccess = [...(alertChannel?.permissionOverwrites?.cache?.values() || [])].some(overwrite => {
      if (overwrite.type !== 0 || overwrite.id === message.guild.roles.everyone.id || !overwrite.allow.has("ViewChannel")) return false;
      const role = message.guild.roles.cache.get(overwrite.id);
      return !role || (!role.permissions.has("Administrator") && !role.permissions.has("ManageGuild"));
    });
    const unsafeMemberAccess = [...(alertChannel?.permissionOverwrites?.cache?.values() || [])].some(overwrite =>
      overwrite.type === 1 && overwrite.id !== client.user?.id && overwrite.id !== message.guild.ownerId && overwrite.allow.has("ViewChannel")
    );
    if (!alertChannel || alertChannel.guildId !== guildId || ![0, 5].includes(alertChannel.type) ||
        everyoneCanView !== false || unsafeRoleAccess || unsafeMemberAccess ||
        !botMember || !alertChannel.permissionsFor(botMember)?.has(["ViewChannel", "SendMessages"])) {
      console.warn("[ON KING SECURITY] งดดำเนินการ เพราะห้องแจ้งเตือนไม่เป็นส่วนตัวหรือสิทธิ์ส่งรายงานไม่พร้อม:", guildId);
      return false;
    }

    let deleted = false;
    try {
      if (message.channel.permissionsFor(botMember)?.has("ManageMessages")) {
        await message.delete();
        deleted = true;
      }
    } catch (error) {
      console.error("[ON KING SECURITY] ลบข้อความไม่สำเร็จ:", error.message);
    }

    if (notify && config.dmNotice) {
      await message.author.send("⚠️ ON KING SECURITY แจ้งเตือน\nข้อความของคุณถูกตรวจพบว่า: " + reason + (deleted ? " และระบบลบข้อความแล้ว" : " แต่บอทยังไม่มีสิทธิ์ลบข้อความในห้องนี้") + "\nกรุณาปฏิบัติตามกฎของเซิร์ฟเวอร์ครับ").catch(() => {});
    }
    if (notify && alertChannel?.isTextBased() && typeof alertChannel.send === "function") {
      const timestamp = new Intl.DateTimeFormat("th-TH", {
        timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "medium", hour12: false
      }).format(new Date());
      const previousMessageId = getConfig(guildId).lastAlertMessageId;
      try {
        // Send first. Keep the previous alert intact if the new send fails.
        const sent = await alertChannel.send({
          content: [
            "🛡️ **ON KING SECURITY ALERT**",
            "สมาชิก: " + String(message.author.tag || message.author.username || message.author.id),
            "User ID: " + message.author.id,
            "ห้อง: <#" + message.channelId + ">",
            "ตรวจพบ: " + reason,
            "ผลการดำเนินการ: " + (deleted ? "ลบข้อความแล้ว + แจ้งสมาชิก" : "ลบไม่สำเร็จ — ตรวจสอบสิทธิ์ Manage Messages"),
            "เวลา: " + timestamp
          ].join("\\n"),
          allowedMentions: { parse: [] }
        });
        // Persist the new message ID before attempting to remove the previous alert.
        const current = getConfig(guildId);
        store.guilds[guildId] = { ...current, lastAlertMessageId: sent.id };
        saveStore(store);
        if (previousMessageId && previousMessageId !== sent.id) {
          const previous = await alertChannel.messages.fetch(previousMessageId).catch(() => null);
          if (previous && previous.author?.id === client.user?.id) {
            await previous.delete().catch(error => console.warn("[ON KING SECURITY] ลบแจ้งเตือนเดิมไม่สำเร็จ:", error.message));
          }
        }
      } catch (error) {
        console.error("[ON KING SECURITY] ส่งหรือบันทึกแจ้งเตือนไม่สำเร็จ; คงข้อความเดิมไว้:", error.message);
      }
    }
    return true;
  }

  return { getConfig, setConfig, inspectMessage };
}

module.exports = { createOnKingSecurity };
