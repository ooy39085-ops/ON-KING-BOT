"use strict";
const fs = require("node:fs");
const path = require("node:path");
function createAuditLog(config) {
  const file = path.resolve(process.cwd(), config.auditFile);
  return {
    record({ guildId, userId, action, result }) {
      const entry = { at: new Date().toISOString(), guildId: String(guildId || ""),
        userId: String(userId || ""), action: String(action || "unknown").slice(0, 40),
        result: String(result || "ok").slice(0, 20) };
      try { fs.appendFileSync(file, JSON.stringify(entry) + "\n", { encoding: "utf8", mode: 0o600 }); }
      catch (error) { console.error("Cybersecurity audit log write failed:", error.message); }
    }
  };
}
module.exports = { createAuditLog };
