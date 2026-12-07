"use strict";
function csvIds(value) {
  return String(value || "").split(",").map(item => item.trim()).filter(item => /^\d{15,25}$/.test(item));
}
const config = Object.freeze({
  enabled: String(process.env.CYBERSECURITY_ENABLED || "true").toLowerCase() !== "false",
  prefix: "!cyber",
  adminIds: csvIds(process.env.CYBER_ADMIN_IDS),
  auditFile: process.env.CYBER_AUDIT_FILE || "cybersecurity-audit.jsonl",
  labsFile: process.env.CYBER_LABS_FILE || "cybersecurity-labs.json",
  maxInputLength: 500,
  maxLabEntries: 100
});
module.exports = { config };
