"use strict";
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const SETTINGS_FILE = path.join(process.cwd(), "on-king-card-settings.json");
function readSettings(guildId) {
  try { const all = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")); return all[guildId] || {}; }
  catch { return {}; }
}
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&apos;" }[c]));
}
function color(value, fallback) { return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? value : fallback; }
async function avatarBuffer(user) {
  if (!user) return null;
  const url = user.displayAvatarURL({ extension: "png", size: 256 });
  const response = await fetch(url);
  if (!response.ok) throw new Error("ดาวน์โหลดรูปโปรไฟล์ Discord ไม่สำเร็จ");
  return Buffer.from(await response.arrayBuffer());
}
async function circleAvatar(buffer, size) {
  if (!buffer) return null;
  const circle = Buffer.from('<svg width="' + size + '" height="' + size + '" xmlns="http://www.w3.org/2000/svg"><circle cx="' + size/2 + '" cy="' + size/2 + '" r="' + (size/2-2) + '" fill="white"/></svg>');
  return sharp(buffer).resize(size, size, { fit: "cover" }).composite([{ input: circle, blend: "dest-in" }]).png().toBuffer();
}
function makeSvg(aName, bName, dateText, ended, cfg) {
  const bg1 = color(ended ? cfg.divorceBackground1 : cfg.coupleBackground1, ended ? "#160a12" : "#ff4f91");
  const bg2 = color(ended ? cfg.divorceBackground2 : cfg.coupleBackground2, ended ? "#08090e" : "#2b0922");
  const accent = color(cfg.accent, "#e8bd63");
  const title = esc(ended ? (cfg.divorceTitle || "ON KING DIVORCE") : (cfg.coupleTitle || "ON KING COUPLE"));
  const subtitle = esc(ended ? (cfg.divorceMessage || "สิ้นสุดความสัมพันธ์") : (cfg.coupleMessage || "เริ่มต้นความรักบทใหม่"));
  const footer = esc(ended ? (cfg.divorceFooter || "ขอบคุณทุกช่วงเวลาที่เคยมีร่วมกัน") : (cfg.coupleFooter || "ขอให้รักนี้อยู่เคียงข้างกันตลอดไป"));
  const date = esc(dateText);
  return Buffer.from(`<svg width="1536" height="512" viewBox="0 0 1536 512" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
    <radialGradient id="glow"><stop stop-color="${accent}" stop-opacity=".48"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fff1b8"/><stop offset=".48" stop-color="${accent}"/><stop offset="1" stop-color="#8d5a1e"/></linearGradient>
    <filter id="shadow"><feGaussianBlur stdDeviation="9"/></filter>
  </defs>
  <rect width="1536" height="512" fill="url(#bg)"/>
  <circle cx="768" cy="245" r="360" fill="url(#glow)"/>
  <path d="M0 35 Q380 130 768 25 T1536 35 M0 480 Q380 380 768 490 T1536 480" fill="none" stroke="${accent}" stroke-width="3" opacity=".65"/>
  <path d="M18 18 H1518 V494 H18 Z" fill="none" stroke="url(#gold)" stroke-width="7"/>
  <path d="M34 34 H1502 V478 H34 Z" fill="none" stroke="${accent}" stroke-width="1.5" opacity=".65"/>
  <g fill="${accent}" opacity=".75"><path d="M768 22 l18 28 -18 28 -18 -28z"/><path d="M768 432 l18 28 -18 28 -18 -28z"/><circle cx="65" cy="256" r="5"/><circle cx="1471" cy="256" r="5"/></g>
  <g><circle cx="322" cy="230" r="137" fill="#050509" stroke="url(#gold)" stroke-width="12"/><circle cx="1214" cy="230" r="137" fill="#050509" stroke="url(#gold)" stroke-width="12"/><circle cx="322" cy="230" r="145" fill="none" stroke="${accent}" stroke-width="2"/><circle cx="1214" cy="230" r="145" fill="none" stroke="${accent}" stroke-width="2"/></g>
  <text x="768" y="92" text-anchor="middle" font-family="Georgia,serif" font-size="66" font-weight="bold" fill="url(#gold)" letter-spacing="5">ON KING</text>
  <text x="768" y="146" text-anchor="middle" font-family="Georgia,serif" font-size="42" font-style="italic" fill="#fff2f7">${title}</text>
  <text x="768" y="214" text-anchor="middle" font-family="Georgia,serif" font-size="82" fill="${ended ? "#ff526b" : "#ffe2ed"}">${ended ? "♡" : "∞"}</text>
  <rect x="500" y="282" width="536" height="72" rx="22" fill="#08070b" fill-opacity=".86" stroke="url(#gold)" stroke-width="4"/>
  <text x="768" y="326" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="bold" fill="#fff1d1">${subtitle}</text>
  <text x="768" y="389" text-anchor="middle" font-family="sans-serif" font-size="23" fill="#fff7e8">${date}</text>
  <text x="768" y="452" text-anchor="middle" font-family="sans-serif" font-size="25" font-weight="bold" fill="url(#gold)">${footer}</text>
  <text x="322" y="412" text-anchor="middle" font-family="sans-serif" font-size="25" fill="#fff">${esc(aName)}</text>
  <text x="1214" y="412" text-anchor="middle" font-family="sans-serif" font-size="25" fill="#fff">${esc(bName)}</text>
  <text x="768" y="492" text-anchor="middle" font-family="Georgia,serif" font-size="15" fill="${accent}" letter-spacing="4">ON KING COMMUNITY • CUPID</text>
  </svg>`);
}
async function renderRelationshipCard(client, relationship, ended = false) {
  const cfg = readSettings(relationship.guildId);
  const a = await client.users.fetch(relationship.user1).catch(() => null);
  const b = await client.users.fetch(relationship.user2).catch(() => null);
  const date = new Date(ended ? relationship.endedAt : relationship.createdAt);
  const dateText = date.toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "long", timeStyle: "short" });
  const baseUrl = String(process.env.ONKING_CUPID_CARD_TEMPLATE_BASE_URL || "https://onking1510u.netlify.app/assets/cupid").replace(/\/$/, "");
  const customBackgroundUrl = String(ended ? cfg.divorceBackgroundImageUrl || "" : cfg.coupleBackgroundImageUrl || "");
  const templateUrl = baseUrl + (ended ? "/on-king-divorce-card.png" : "/on-king-couple-card.png");
  let base;
  try {
    const selectedUrl = customBackgroundUrl || templateUrl;
    const storageBase = String(process.env.SUPABASE_URL || "https://alfaddeavpefqobspvxt.supabase.co").replace(/\/$/, "");
    if (customBackgroundUrl && !customBackgroundUrl.startsWith(storageBase + "/storage/v1/object/public/Site-Assets/cupid-cards/")) throw new Error("URL ภาพพื้นหลัง CUPID ไม่ได้รับอนุญาต");
    const response = await fetch(selectedUrl);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > 5 * 1024 * 1024) throw new Error("ไฟล์ภาพพื้นหลังมีขนาดเกิน 5 MB");
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.length > 5 * 1024 * 1024) throw new Error("ไฟล์ภาพพื้นหลังมีขนาดเกิน 5 MB");
    base = await sharp(raw).resize(1536, 512, { fit: "cover" }).png().toBuffer();
  } catch (error) {
    console.warn("ไม่สามารถโหลดภาพต้นแบบ CUPID ได้ ใช้พื้นหลังสำรอง:", error.message);
    base = await sharp(makeSvg(a?.username || "สมาชิก 1", b?.username || "สมาชิก 2", dateText, ended, cfg)).png().toBuffer();
  }
  const bg1 = color(ended ? cfg.divorceBackground1 : cfg.coupleBackground1, ended ? "#160a12" : "#ff4f91");
  const bg2 = color(ended ? cfg.divorceBackground2 : cfg.coupleBackground2, ended ? "#08090e" : "#2b0922");
  const accent = color(cfg.accent, "#e8bd63");
  const title = esc(ended ? (cfg.divorceTitle || "Divorce") : (cfg.coupleTitle || "Couple"));
  const message = esc(ended ? (cfg.divorceMessage || "สิ้นสุดความสัมพันธ์") : (cfg.coupleMessage || "เริ่มคบกันเมื่อ"));
  const footer = esc(ended ? (cfg.divorceFooter || "ขอบคุณทุกช่วงเวลาที่เคยมีร่วมกัน") : (cfg.coupleFooter || "ขอให้รักนี้อยู่เคียงข้างกันตลอดไป"));
  const pos = (key, fallback, min, max) => {
    const value = Number(cfg[key]);
    return Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : fallback;
  };
  const avatarLeftX = pos("avatarLeftX", 200, 50, 420);
  const avatarRightX = pos("avatarRightX", 1092, 900, 1236);
  const avatarTop = pos("avatarTop", 98, 40, 200);
  const avatarSize = pos("avatarSize", 244, 120, 300);
  const titleY = pos("titleY", 177, 90, 220);
  const messageY = pos("messageY", 374, 300, 410);
  const dateY = pos("dateY", 418, 370, 460);
  const nameY = pos("nameY", 402, 330, 450);
  const footerY = pos("footerY", 483, 440, 505);
  const customLayout = cfg.cardLayout?.[ended ? "divorce" : "couple"] || null;
  const layoutValue = (key, fallback) => {
    const item = customLayout && typeof customLayout === "object" ? customLayout[key] : null;
    if (!item || typeof item !== "object") return fallback;
    const bounded = (field, min, max, defaultValue) => {
      const value = Number(item[field]);
      return Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : defaultValue;
    };
    return {
      x: bounded("x", 0, 1536, fallback.x),
      y: bounded("y", 0, 512, fallback.y),
      w: bounded("w", 80, 1200, fallback.w),
      h: bounded("h", 20, 420, fallback.h),
      fontSize: bounded("fontSize", 12, 90, fallback.fontSize)
    };
  };
  const avatar1Value = layoutValue("avatar1", { x: avatarLeftX, y: avatarTop, w: avatarSize, h: avatarSize, fontSize: 25 });
  const avatar2Value = layoutValue("avatar2", { x: avatarRightX, y: avatarTop, w: avatarSize, h: avatarSize, fontSize: 25 });
  const avatar1 = customLayout?.avatar1 ? { ...avatar1Value, x: Math.round(avatar1Value.x-avatar1Value.w/2), y: Math.round(avatar1Value.y-avatar1Value.h/2) } : avatar1Value;
  const avatar2 = customLayout?.avatar2 ? { ...avatar2Value, x: Math.round(avatar2Value.x-avatar2Value.w/2), y: Math.round(avatar2Value.y-avatar2Value.h/2) } : avatar2Value;
  const titleLayout = layoutValue("title", { x: 768, y: titleY, w: 700, h: 66, fontSize: 54 });
  const messageLayout = layoutValue("message", { x: 768, y: messageY, w: 700, h: 42, fontSize: 23 });
  const dateLayout = layoutValue("date", { x: 768, y: dateY, w: 700, h: 36, fontSize: 19 });
  const name1Layout = layoutValue("name1", { x: 322, y: nameY, w: 400, h: 38, fontSize: 25 });
  const name2Layout = layoutValue("name2", { x: 1214, y: nameY, w: 400, h: 38, fontSize: 25 });
  const footerLayout = layoutValue("footer", { x: 768, y: footerY, w: 800, h: 38, fontSize: 23 });
  const tint = Buffer.from(`<svg width="1536" height="512" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="t" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${bg1}" stop-opacity=".25"/><stop offset="1" stop-color="${bg2}" stop-opacity=".30"/></linearGradient></defs><rect width="1536" height="512" fill="url(#t)"/></svg>`);
  const overlay = Buffer.from(`<svg width="1536" height="512" xmlns="http://www.w3.org/2000/svg">
    <defs><filter id="shadow"><feGaussianBlur stdDeviation="3"/></filter></defs>
    <rect x="600" y="112" width="336" height="88" rx="24" fill="#10070d" fill-opacity=".35"/>
    <text x="${titleLayout.x}" y="${titleLayout.y + titleLayout.fontSize * 0.35}" text-anchor="middle" font-family="Georgia,serif" font-size="${titleLayout.fontSize}" textLength="${titleLayout.w}" lengthAdjust="spacingAndGlyphs" font-style="italic" font-weight="bold" fill="${accent}" stroke="#210b16" stroke-width="1">${title}</text>
    <rect x="586" y="344" width="364" height="43" rx="12" fill="#08060a" fill-opacity=".88" stroke="${accent}" stroke-width="2"/>
    <text x="${messageLayout.x}" y="${messageLayout.y + messageLayout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${messageLayout.fontSize}" textLength="${messageLayout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff1d1">${message}</text>
    <rect x="574" y="392" width="388" height="39" rx="10" fill="#08060a" fill-opacity=".90" stroke="${accent}" stroke-width="1.5"/>
    <text x="${dateLayout.x}" y="${dateLayout.y + dateLayout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${dateLayout.fontSize}" textLength="${dateLayout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff">${esc(dateText)}</text>
    <text x="${name1Layout.x}" y="${name1Layout.y + name1Layout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${name1Layout.fontSize}" textLength="${name1Layout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff" stroke="#190811" stroke-width="1">${esc(a?.globalName || a?.username || "สมาชิก 1")}</text>
    <text x="${name2Layout.x}" y="${name2Layout.y + name2Layout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${name2Layout.fontSize}" textLength="${name2Layout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff" stroke="#190811" stroke-width="1">${esc(b?.globalName || b?.username || "สมาชิก 2")}</text>
    <rect x="470" y="454" width="596" height="42" rx="12" fill="#08060a" fill-opacity=".78"/>
    <text x="${footerLayout.x}" y="${footerLayout.y + footerLayout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${footerLayout.fontSize}" textLength="${footerLayout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="${accent}">${footer}</text>
  </svg>`);
  const layers = [{ input: base }, { input: tint, blend: "soft-light" }, { input: overlay }];
  const left = await avatarBuffer(a), right = await avatarBuffer(b);
  if (left) layers.push({ input: await circleAvatar(left, avatar1.w), left: avatar1.x, top: avatar1.y });
  if (right) layers.push({ input: await circleAvatar(right, avatar2.w), left: avatar2.x, top: avatar2.y });
  return sharp({ create: { width: 1536, height: 512, channels: 4, background: "#08080a" } }).composite(layers).png().toBuffer();
}
module.exports = { renderRelationshipCard, readSettings };
