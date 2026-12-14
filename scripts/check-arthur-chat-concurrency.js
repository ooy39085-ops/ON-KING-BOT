"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const originalDirectory = process.cwd();
const originalFetch = global.fetch;
const modulePath = path.join(originalDirectory, "arthur-ai.js");
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "arthur-ai-concurrency-"));

async function main() {
  let releaseFetch;
  let notifyFetchStarted;
  const fetchStarted = new Promise(resolve => { notifyFetchStarted = resolve; });
  global.fetch = async () => {
    notifyFetchStarted();
    await new Promise(resolve => { releaseFetch = resolve; });
    return {
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] })
    };
  };

  process.chdir(temporaryDirectory);
  const { createArthurAI } = require(modulePath);
  const ai = createArthurAI({ apiKey: "test", concurrency: 1, cooldownMs: 1000 });
  const guildId = "111111111111111111";
  const first = ai.chat(guildId, "member-one", "hello");
  await fetchStarted;
  await assert.rejects(
    ai.chat(guildId, "member-two", "hello"),
    error => error && error.status === 429
  );
  releaseFetch();
  const result = await first;
  assert.equal(result.answer, "ok");
  process.stdout.write("ARTHUR dashboard chat shares the configured concurrency limit OK\n");
}

main().finally(() => {
  global.fetch = originalFetch;
  process.chdir(originalDirectory);
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
