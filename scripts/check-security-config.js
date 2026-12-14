"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const originalDirectory = process.cwd();
  const modulePath = path.join(originalDirectory, "onking-security.js");
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "onking-security-check-"));

  try {
    process.chdir(temporaryDirectory);
    const { createOnKingSecurity } = require(modulePath);
    const security = createOnKingSecurity({});
    const firstGuild = "111111111111111111";
    const secondGuild = "222222222222222222";
    const exemptChannel = "444444444444444444";
    security.setConfig(firstGuild, {
      alertChannelId: "333333333333333333",
      exemptChannelIds: [exemptChannel]
    });

    const first = security.getConfig(firstGuild);
    const second = security.getConfig(secondGuild);
    assert.equal(first.alertChannelId, "333333333333333333");
    assert.deepEqual(first.exemptChannelIds, [exemptChannel]);
    assert.equal(second.alertChannelId, "");
    assert.deepEqual(second.exemptChannelIds, []);

    const makeMessage = (guildId, channelId) => ({
      guild: { id: guildId },
      author: { id: "555555555555555555", bot: false },
      channelId,
      content: "https://example.test"
    });
    assert.equal(await security.inspectMessage(makeMessage(secondGuild, "666666666666666666")), false,
      "Security must fail closed until a private alert channel is configured");
    assert.equal(await security.inspectMessage(makeMessage(firstGuild, exemptChannel)), false,
      "Exempt channels must bypass moderation");

    process.stdout.write("ON KING Security isolation, fail-closed setup, and channel exemptions OK (temporary directory)\\n");
  } finally {
    process.chdir(originalDirectory);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write(String(error.stack || error) + "\\n");
  process.exitCode = 1;
});
