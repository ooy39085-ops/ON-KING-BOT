"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const originalDirectory = process.cwd();
const modulePath = path.join(originalDirectory, "onking-security.js");
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "onking-security-check-"));

try {
  process.chdir(temporaryDirectory);
  const { createOnKingSecurity } = require(modulePath);
  const security = createOnKingSecurity({});
  const firstGuild = "111111111111111111";
  const secondGuild = "222222222222222222";
  security.setConfig(firstGuild, {
    alertChannelId: "333333333333333333",
    exemptChannelIds: ["444444444444444444"]
  });
  const first = security.getConfig(firstGuild);
  const second = security.getConfig(secondGuild);
  assert.equal(first.alertChannelId, "333333333333333333");
  assert.deepEqual(first.exemptChannelIds, ["444444444444444444"]);
  assert.equal(second.alertChannelId, "");
  assert.deepEqual(second.exemptChannelIds, []);
  process.stdout.write("ON KING Security per-guild isolation OK (temporary directory)\n");
} finally {
  process.chdir(originalDirectory);
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}
