"use strict";
const { config } = require("./config");
const { parseCyberCommand } = require("./command-parser");
const { createLabManager } = require("./lab-manager");
const { createAuditLog } = require("./audit-log");
const { createSecurityEngine } = require("./security-engine");

function createCybersecurity() {
  const labs = createLabManager(config);
  const audit = createAuditLog(config);
  const engine = createSecurityEngine({ config, labs, audit });

  return {
    async handleMessage(message) {
      if (!config.enabled || !message || message.author?.bot || !message.guildId) return false;
      const parsed = parseCyberCommand(message.content, config.prefix);
      if (!parsed) return false;
      if (parsed.error) {
        await message.reply({ content: parsed.error, allowedMentions: { repliedUser: false, parse: [] } });
        return true;
      }
      try {
        await engine.handle(message, parsed);
      } catch (error) {
        audit.record({ guildId: message.guildId, userId: message.author.id, action: parsed.action, result: "error" });
        console.error("Cybersecurity command failed:", error);
        await message.reply({ content: "ระบบ Cybersecurity ขัดข้องชั่วคราวครับ", allowedMentions: { repliedUser: false, parse: [] } }).catch(() => {});
      }
      return true;
    },
    getStatus() {
      return { enabled: config.enabled, prefix: config.prefix, labCount: labs.list().length };
    }
  };
}
module.exports = { createCybersecurity };
