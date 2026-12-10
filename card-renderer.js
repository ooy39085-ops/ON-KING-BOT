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
  return Buffer.from(`<svg width="1536" height="512" viewBox="0 0 1536 512" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fff1b8"/><stop offset=".5" stop-color="${accent}"/><stop offset="1" stop-color="#8d5a1e"/></linearGradient></defs>
    <rect width="1536" height="512" fill="url(#bg)"/>
    <path d="M0 35 Q380 130 768 25 T1536 35 M0 480 Q380 380 768 490 T1536 480" fill="none" stroke="${accent}" stroke-width="3" opacity=".65"/>
    <path d="M18 18 H1518 V494 H18 Z" fill="none" stroke="url(#gold)" stroke-width="7"/>
    <path d="M34 34 H1502 V478 H34 Z" fill="none" stroke="${accent}" stroke-width="1.5" opacity=".65"/>
    <g fill="${accent}" opacity=".75"><path d="M768 22 l18 28 -18 28 -18 -28z"/><path d="M768 432 l18 28 -18 28 -18 -28z"/></g>
  </svg>`);
}
async function renderRelationshipCard(client, relationship, ended = false) {
  const cfg = readSettings(relationship.guildId);
  const a = await client.users.fetch(relationship.user1).catch(() => null);
  const b = await client.users.fetch(relationship.user2).catch(() => null);
  const date = new Date(ended ? relationship.endedAt : relationship.createdAt);
  const dateParts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", day: "2-digit", month: "2-digit", year: "2-digit" }).formatToParts(date).map(part => [part.type, part.value]));
  const buddhistYear2 = String((Number(dateParts.year) + 543) % 100).padStart(2, "0");
  const dateText = dateParts.day + "/" + dateParts.month + "/" + buddhistYear2;
  const timeText = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date) + " น.";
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
  const showDate = cfg.cardShowDate === true;
  const showMessage = cfg.cardShowMessage === true;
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
  // The editor and renderer both store avatar positions as the top-left corner.
  const avatar1 = avatar1Value;
  const avatar2 = avatar2Value;
  const titleLayout = layoutValue("title", { x: 768, y: titleY, w: 700, h: 66, fontSize: 54 });
  const messageLayout = layoutValue("message", { x: 768, y: messageY, w: 700, h: 42, fontSize: 23 });
  const dateLayout = layoutValue("date", { x: 768, y: dateY, w: 700, h: 36, fontSize: 19 });
  const timeLayout = layoutValue("time", { x: 768, y: 462, w: 500, h: 36, fontSize: 22 });
  const name1Layout = layoutValue("name1", { x: 322, y: nameY, w: 400, h: 38, fontSize: 25 });
  const name2Layout = layoutValue("name2", { x: 1214, y: nameY, w: 400, h: 38, fontSize: 25 });
  const footerLayout = layoutValue("footer", { x: 768, y: footerY, w: 800, h: 38, fontSize: 23 });
  const tint = Buffer.from(`<svg width="1536" height="512" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="t" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${bg1}" stop-opacity=".25"/><stop offset="1" stop-color="${bg2}" stop-opacity=".30"/></linearGradient></defs><rect width="1536" height="512" fill="url(#t)"/></svg>`);
  const overlay = Buffer.from(`<svg width="1536" height="512" xmlns="http://www.w3.org/2000/svg">
    <text x="${name1Layout.x}" y="${name1Layout.y + name1Layout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${name1Layout.fontSize}" textLength="${name1Layout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff" stroke="#190811" stroke-width="1">${esc(a?.globalName || a?.username || "สมาชิก 1")}</text>
    <text x="${name2Layout.x}" y="${name2Layout.y + name2Layout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${name2Layout.fontSize}" textLength="${name2Layout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff" stroke="#190811" stroke-width="1">${esc(b?.globalName || b?.username || "สมาชิก 2")}</text>
    <text x="${timeLayout.x}" y="${timeLayout.y + timeLayout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${timeLayout.fontSize}" textLength="${timeLayout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff1d1" stroke="#190811" stroke-width="1">${esc(timeText)}</text>
    ${showDate ? `<text x="${dateLayout.x}" y="${dateLayout.y + dateLayout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${dateLayout.fontSize}" textLength="${dateLayout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff">${esc(dateText)}</text>` : ""}
    ${showMessage ? `<text x="${messageLayout.x}" y="${messageLayout.y + messageLayout.fontSize * 0.35}" text-anchor="middle" font-family="sans-serif" font-size="${messageLayout.fontSize}" textLength="${messageLayout.w}" lengthAdjust="spacingAndGlyphs" font-weight="bold" fill="#fff1d1">${message}</text>` : ""}
  </svg>`);
  const layers = [{ input: base }, { input: tint, blend: "soft-light" }, { input: overlay }];
  const left = await avatarBuffer(a), right = await avatarBuffer(b);
  if (left) layers.push({ input: await circleAvatar(left, avatar1.w), left: avatar1.x, top: avatar1.y });
  if (right) layers.push({ input: await circleAvatar(right, avatar2.w), left: avatar2.x, top: avatar2.y });
  return sharp({ create: { width: 1536, height: 512, channels: 4, background: "#08080a" } }).composite(layers).png().toBuffer();
}

async function renderArthurSecurityCard(report, botAvatarUrl = "") {
  const width = 1200, rowHeight = 76, top = 330;
  const labels = {
    viewChannels: ["View server channels", "View Channel permission"],
    manageMessages: ["Manage messages", "Manage Messages permission"],
    manageRoles: ["Manage roles", "Manage Roles permission"],
    viewAuditLog: ["View audit log", "View Audit Log permission"],
    sendMessages: ["Send messages", "Can send messages in at least one channel"],
    reportChannel: ["Arthur report channel", "Bot can access the selected report channel"]
  };
  const rows = report.checks.map((item, index) => {
    const y = top + index * rowHeight;
    const ok = item.ok === true;
    const status = ok ? "PASS" : "NEEDS FIX";
    const statusColor = ok ? "#42c98a" : "#ff7373";
    const label = labels[item.key] || [String(item.key || "Security check"), "Permission check"];
    return \`<rect x="42" y="\${y}" width="1116" height="62" rx="12" fill="\${index % 2 ? "#202735" : "#252e3d"}"/>
      <circle cx="76" cy="\${y+31}" r="15" fill="\${statusColor}" opacity=".18"/>
      <text x="76" y="\${y+38}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="20" font-weight="700" fill="\${statusColor}">\${ok ? "✓" : "!"}</text>
      <text x="112" y="\${y+37}" font-family="DejaVu Sans, sans-serif" font-size="22" font-weight="600" fill="#f4f6fb">\${escapeSvg(label[0])}</text>
      <text x="820" y="\${y+37}" font-family="DejaVu Sans, sans-serif" font-size="16" fill="#aab4c5">\${escapeSvg(label[1])}</text>
      <text x="1125" y="\${y+37}" text-anchor="end" font-family="DejaVu Sans, sans-serif" font-size="17" font-weight="700" fill="\${statusColor}">\${status}</text>\`;
  }).join("");
  const date = new Intl.DateTimeFormat("en-GB", { timeZone:"Asia/Bangkok", day:"2-digit", month:"short", year:"numeric", hour:"2-digit", minute:"2-digit", hourCycle:"h23" }).format(new Date(report.checkedAt));
  const scoreColor = report.score >= 80 ? "#42c98a" : report.score >= 50 ? "#e7b94f" : "#ff7373";
  const findings = report.findings.length;
  const height = top + report.checks.length * rowHeight + 112;
  const svg = \`<svg width="\${width}" height="\${height}" viewBox="0 0 1200 \${height}" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#111722"/><stop offset="1" stop-color="#090d14"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#fff0b0"/><stop offset=".5" stop-color="#d9ad4b"/><stop offset="1" stop-color="#8c6324"/></linearGradient></defs>
  <rect width="1200" height="\${height}" rx="24" fill="url(#bg)"/>
  <rect x="10" y="10" width="1180" height="\${height-20}" rx="20" fill="none" stroke="url(#gold)" stroke-width="3"/>
  <text x="150" y="66" font-family="DejaVu Sans, sans-serif" font-size="32" font-weight="800" letter-spacing="1.2" fill="#f6d98b">ON KING COMMUNITY</text>
  <text x="150" y="108" font-family="DejaVu Sans, sans-serif" font-size="25" font-weight="700" fill="#f5f7fb">ARTHUR • SECURITY REPORT</text>
  <text x="150" y="143" font-family="DejaVu Sans, sans-serif" font-size="16" fill="#9ca8bb">SERVER SECURITY OVERVIEW  |  LAST CHECKED: \${escapeSvg(date)} (UTC+7)</text>
  <rect x="42" y="170" width="1116" height="112" rx="16" fill="#202735" stroke="#394456"/>
  <text x="72" y="208" font-family="DejaVu Sans, sans-serif" font-size="17" fill="#b9c3d3">SECURITY SCORE</text>
  <text x="72" y="258" font-family="DejaVu Sans, sans-serif" font-size="43" font-weight="800" fill="\${scoreColor}">\${report.score}%</text>
  <text x="410" y="208" font-family="DejaVu Sans, sans-serif" font-size="17" fill="#b9c3d3">CHECKS PASSED</text>
  <text x="410" y="254" font-family="DejaVu Sans, sans-serif" font-size="30" font-weight="700" fill="#f4f6fb">\${report.passed} / \${report.total}</text>
  <text x="690" y="208" font-family="DejaVu Sans, sans-serif" font-size="17" fill="#b9c3d3">ISSUES TO FIX</text>
  <text x="690" y="254" font-family="DejaVu Sans, sans-serif" font-size="30" font-weight="700" fill="\${findings ? "#ff8585" : "#42c98a"}">\${findings}</text>
  <text x="42" y="312" font-family="DejaVu Sans, sans-serif" font-size="17" font-weight="700" fill="#d9b45d">SECURITY CHECKLIST</text>
  \${rows}
  <text x="48" y="\${height-32}" font-family="DejaVu Sans, sans-serif" font-size="14" fill="#8793a7">SCOPE: BASIC BOT PERMISSION CHECKS ONLY — NOT A FULL SERVER VULNERABILITY SCAN</text>
  </svg>\`;
  const layers = [{ input: Buffer.from(svg) }];
  if (botAvatarUrl) {
    try {
      const response = await fetch(botAvatarUrl);
      if (!response.ok) throw new Error("HTTP " + response.status);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 4 * 1024 * 1024) throw new Error("Avatar exceeds 4 MB");
      const avatar = await sharp(bytes).resize(76, 76, { fit: "cover" }).png().toBuffer();
      const frame = Buffer.from('<svg width="84" height="84" xmlns="http://www.w3.org/2000/svg"><circle cx="42" cy="42" r="41" fill="#d9ad4b"/><circle cx="42" cy="42" r="37" fill="#111722"/></svg>');
      const mask = Buffer.from('<svg width="76" height="76" xmlns="http://www.w3.org/2000/svg"><circle cx="38" cy="38" r="38" fill="white"/></svg>');
      const roundAvatar = await sharp(avatar).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
      layers.push({ input: frame, left: 42, top: 25 });
      layers.push({ input: roundAvatar, left: 46, top: 29 });
    } catch (error) { console.warn("[ARTHUR SECURITY] Could not load bot avatar:", error.message); }
  }
  return sharp({ create: { width, height, channels: 4, background: "#080d14" } }).composite(layers).png().toBuffer();
}
function escapeSvg(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&apos;" }[ch]));
}

module.exports = { renderRelationshipCard, renderArthurSecurityCard, readSettings };
