"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
function isPrivateIPv4(host) {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 169 && b === 254);
}
function isAllowedLabTarget(value) {
  const target = String(value || "").trim().toLowerCase();
  if (!target || target.length > 253 || /[\s/@?#]/.test(target)) return false;
  if (target === "localhost" || target.endsWith(".localhost") || target.endsWith(".test") || target.endsWith(".internal")) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(target)) return isPrivateIPv4(target);
  return false;
}
function createLabManager(config) {
  const file = path.resolve(process.cwd(), config.labsFile);
  function read() {
    try { const value = JSON.parse(fs.readFileSync(file, "utf8")); return Array.isArray(value) ? value : []; }
    catch { return []; }
  }
  function write(items) {
    const temporary = file + ".tmp";
    fs.writeFileSync(temporary, JSON.stringify(items, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temporary, file);
  }
  return {
    list() { return read().map(({ id, name, target, createdAt }) => ({ id, name, target, createdAt })); },
    add(name, target, actorId) {
      const cleanName = String(name || "").trim().slice(0, 40);
      const cleanTarget = String(target || "").trim().toLowerCase();
      if (!cleanName || !isAllowedLabTarget(cleanTarget)) throw new Error("Lab อนุญาตเฉพาะ localhost, private IPv4 หรือโดเมน .test/.internal เท่านั้นครับ");
      const items = read();
      if (items.length >= config.maxLabEntries) throw new Error("จำนวน Lab ถึงขีดจำกัดแล้วครับ");
      if (items.some(item => item.target === cleanTarget)) throw new Error("เป้าหมายนี้อยู่ใน Lab แล้วครับ");
      const entry = { id: crypto.randomBytes(4).toString("hex"), name: cleanName, target: cleanTarget, createdAt: new Date().toISOString(), createdBy: actorId };
      items.push(entry); write(items);
      return { id: entry.id, name: entry.name, target: entry.target, createdAt: entry.createdAt };
    },
    remove(id) {
      const items = read(), next = items.filter(item => item.id !== String(id));
      if (next.length === items.length) return false;
      write(next); return true;
    }
  };
}
module.exports = { createLabManager, isAllowedLabTarget };
