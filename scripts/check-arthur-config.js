"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const originalDirectory = process.cwd();
const modulePath = path.join(originalDirectory, "arthur-ai.js");
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "arthur-ai-check-"));

try {
  process.chdir(temporaryDirectory);
  const { createArthurAI } = require(modulePath);
  const ai = createArthurAI({ apiKey: "test" });
  const firstGuild = "111111111111111111";
  const secondGuild = "222222222222222222";
  ai.setChannel("333333333333333333", firstGuild);
  ai.setChannel("444444444444444444", secondGuild);
  assert.equal(ai.getStatus(firstGuild).channelId, "333333333333333333");
  assert.equal(ai.getStatus(secondGuild).channelId, "444444444444444444");
  process.stdout.write("ARTHUR per-guild isolation OK (temporary directory)\n");
} finally {
  process.chdir(originalDirectory);
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}
