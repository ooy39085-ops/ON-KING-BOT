"use strict";

const fs = require("node:fs");
const path = require("node:path");
const fontDir = path.join(__dirname, "fonts");
const fontBase64Path = path.join(fontDir, "NotoSansThai-Regular.ttf.base64");
const fontPath = path.join(fontDir, "NotoSansThai-Regular.ttf");
const fontConfigPath = path.join(fontDir, "fonts.conf");
try {
  fs.mkdirSync(fontDir, { recursive: true });
  if (!fs.existsSync(fontPath)) fs.writeFileSync(fontPath, fs.readFileSync(fontBase64Path, "utf8").replace(/\\s/g, ""), "base64");
  fs.writeFileSync(fontConfigPath,
    '<?xml version="1.0"?>' +
    '<fontconfig><dir>' + fontDir + '</dir><cachedir>/tmp/onking-font-cache</cachedir>' +
    '<include ignore_missing="yes">/etc/fonts/fonts.conf</include></fontconfig>',
    "utf8");
  process.env.FONTCONFIG_FILE = fontConfigPath;
} catch (error) {
  console.error("[ADMIN AUDIT CARD] Thai font setup failed:", error.message);
}

const sharp = require("sharp");
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&apos;" }[c]));
}

function wrap(value, max = 62) {
  const text = String(value || "ไม่ระบุ");
  const segments = typeof Intl.Segmenter === "function"
    ? [...new Intl.Segmenter("th", { granularity: "grapheme" }).segment(text)].map(item => item.segment)
    : Array.from(text);
  const out = [];
  for (let i = 0; i < segments.length; i += max) out.push(segments.slice(i, i + max).join(""));
  return out.length ? out : ["ไม่ระบุ"];
}

async function renderAdminActivityCard(data = {}) {
  const rows = [
    ["ผู้ดำเนินการ", data.executorName || "ไม่ระบุ", data.executorRoles || "ไม่มีชื่อยศ"],
    ["สมาชิกเป้าหมาย", data.targetName || "ไม่ระบุ", data.targetRoles || "ไม่มีชื่อยศ"],
    ["การกระทำ", data.action || "กิจกรรมแอดมิน", data.details || ""],
    ["เวลา", data.time || new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }), data.reason ? "เหตุผล: " + data.reason : ""]
  ];
  let y = 250;
  const blocks = rows.map(([label, value, extra]) => {
    const valueLines = wrap(value, 54);
    const extraLines = extra ? wrap(extra, 70) : [];
    const h = 54 + valueLines.length * 34 + extraLines.length * 27;
    const content = [
      '<text x="76" y="' + (y + 34) + '" font-family="Noto Sans Thai, sans-serif" font-size="22" font-weight="700" fill="#d9b45d">' + esc(label) + '</text>',
      ...valueLines.map((line, i) => '<text x="76" y="' + (y + 72 + i * 34) + '" font-family="Noto Sans Thai, sans-serif" font-size="28" font-weight="700" fill="#f7f4eb">' + esc(line) + '</text>'),
      ...extraLines.map((line, i) => '<text x="76" y="' + (y + 78 + valueLines.length * 34 + i * 27) + '" font-family="Noto Sans Thai, sans-serif" font-size="20" fill="#b9c1cf">' + esc(line) + '</text>')
    ].join("");
    const block = '<rect x="48" y="' + y + '" width="1104" height="' + h + '" rx="16" fill="#202735" stroke="#4a4028"/>' + content;
    y += h + 18;
    return block;
  }).join("");
  const height = y + 68;
  const svg = '<svg width="1200" height="' + height + '" viewBox="0 0 1200 ' + height + '" xmlns="http://www.w3.org/2000/svg">' +
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#151922"/><stop offset="1" stop-color="#080a0f"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#fff0b0"/><stop offset=".5" stop-color="#d9ad4b"/><stop offset="1" stop-color="#8c6324"/></linearGradient></defs>' +
    '<rect width="1200" height="' + height + '" rx="26" fill="url(#bg)"/><rect x="12" y="12" width="1176" height="' + (height - 24) + '" rx="20" fill="none" stroke="url(#gold)" stroke-width="4"/>' +
    '<g transform="translate(600 18)">' +
    '<path d="M-43 43 L-57 8 L-29 27 L-12 -2 L0 25 L17 -2 L30 27 L57 8 L43 43 Z" fill="#d9ad4b" stroke="#fff0b0" stroke-width="2"/>' +
    '<path d="M-43 49 H43 L37 58 H-37 Z" fill="#d9ad4b"/>' +
    '<circle cx="-57" cy="7" r="5" fill="#fff0b0"/><circle cx="0" cy="-2" r="5" fill="#fff0b0"/><circle cx="57" cy="7" r="5" fill="#fff0b0"/>' +
    '<text x="0" y="111" text-anchor="middle" font-size="76" font-weight="900" font-style="italic" letter-spacing="-5" fill="#f5f4f0" stroke="#f5f4f0" stroke-width=".6">ONK</text>' +
    '<text x="0" y="139" text-anchor="middle" font-size="22" font-weight="800" font-style="italic" letter-spacing="2.5" fill="#f5f4f0">COMMUNITY</text></g>' +
    '<text x="600" y="190" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" font-weight="700" letter-spacing="2" fill="#d9b45d">ADMIN ACTIVITY REPORT</text>' +
    '<path d="M70 207 H1130" stroke="#9c7936" stroke-width="2" opacity=".8"/>' +
    blocks +
    '<text x="600" y="' + (height - 28) + '" text-anchor="middle" font-size="16" fill="#8793a7">ONE COMMUNITY • ONE FAMILY • ONE KING</text></svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = { renderAdminActivityCard };
