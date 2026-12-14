"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const originalDirectory = process.cwd();
  const modulePath = path.join(originalDirectory, "admin-logs.js");
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "onking-member-history-check-"));
  try {
    process.chdir(temporaryDirectory);
    const { createAdminLogs } = require(modulePath);
    const logs = createAdminLogs({ user: { id: "999999999999999999" } });
    const guildId = "111111111111111111";
    const userId = "222222222222222222";
    await logs.onMessageCreate({
      guild: { id: guildId },
      author: { id: userId, bot: false, tag: "Member#0001", username: "Member" },
      member: { displayName: "Member" },
      channelId: "333333333333333333",
      content: "private message content must not be stored"
    });
    const recent = logs.getRecentActivity(guildId, userId, 10);
    assert.equal(recent.length, 1);
    assert.equal(recent[0].action, "ส่งข้อความ");
    assert.equal(recent[0].channelId, "333333333333333333");
    assert.equal(JSON.stringify(recent).includes("private message content"), false,
      "Member activity history stores metadata only, not full message contents");

    const file = path.join(temporaryDirectory, "onking-member-activity.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    saved.records.push({
      guildId, userId, username: "Member", action: "old activity",
      channelId: "", actorId: "", actorName: "",
      timestamp: Date.now() - 91 * 24 * 60 * 60 * 1000, details: ""
    });
    fs.writeFileSync(file, JSON.stringify(saved));
    const afterPrune = logs.getRecentActivity(guildId, userId, 10);
    assert.equal(afterPrune.length, 1);
    assert.equal(afterPrune.some(item => item.action === "old activity"), false,
      "Activities older than 90 days are removed");
    process.stdout.write("ON KING member history: activity capture, privacy, and 90-day retention OK\n");
  } finally {
    process.chdir(originalDirectory);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
main().catch(error => {
  process.stderr.write(String(error.stack || error) + "\n");
  process.exitCode = 1;
});
