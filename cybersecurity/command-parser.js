"use strict";
function tokenize(input) {
  const tokens = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = pattern.exec(input)) !== null) tokens.push(match[1] ?? match[2] ?? match[3]);
  return tokens;
}
function parseCyberCommand(content, prefix = "!cyber") {
  const raw = String(content || "").trim();
  if (!raw.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  if (raw.length > prefix.length && !/\s/.test(raw[prefix.length])) return null;
  if (raw.length > 2000) return { error: "คำสั่งยาวเกินไปครับ" };
  const remainder = raw.slice(prefix.length).trim();
  if (!remainder) return { action: "help", args: [], raw: "" };
  const tokens = tokenize(remainder);
  return { action: String(tokens.shift() || "help").toLowerCase(), args: tokens, raw: remainder };
}
module.exports = { parseCyberCommand, tokenize };
