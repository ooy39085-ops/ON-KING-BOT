"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const originalDirectory = process.cwd();
  const modulePath = path.join(originalDirectory, "onking-security.js");
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "onking-security-alert-check-"));
  try {
    process.chdir(temporaryDirectory);
    const { createOnKingSecurity } = require(modulePath);
    const guildId = "111111111111111111";
    const botMember = { id: "999999999999999999" };
    const stored = new Map();
    const sent = [];
    let nextId = 0;
    let failNextSend = false;
    const everyone = { id: "everyone" };
    const alertChannel = {
      id: "333333333333333333",
      guildId,
      type: 0,
      permissionOverwrites: { cache: new Map() },
      isTextBased: () => true,
      permissionsFor(subject) {
        return { has: () => subject === everyone ? false : true };
      },
      messages: {
        fetch: async id => stored.get(id) || null
      },
      async send(payload) {
        if (failNextSend) {
          failNextSend = false;
          throw new Error("simulated send failure");
        }
        const item = {
          id: "alert-" + (++nextId),
          author: { id: botMember.id },
          payload,
          deleted: false,
          async delete() { this.deleted = true; }
        };
        stored.set(item.id, item);
        sent.push(item);
        return item;
      }
    };
    const guild = {
      id: guildId,
      ownerId: "888888888888888888",
      roles: { everyone },
      channels: { fetch: async () => alertChannel },
      members: { me: botMember, fetchMe: async () => botMember }
    };
    const client = { user: { id: botMember.id } };
    const security = createOnKingSecurity(client);
    security.setConfig(guildId, {
      alertChannelId: alertChannel.id,
      antiSpam: false,
      antiLink: true,
      blockDiscordInvites: false,
      blockShortLinks: false,
      blockSuspiciousLinks: false,
      blockedDomains: ["blocked.test"],
      dmNotice: false
    });

    function makeMessage(id) {
      return {
        guild,
        author: {
          id,
          bot: false,
          tag: "Member" + id,
          username: "Member",
          send: async () => {}
        },
        channelId: "444444444444444444",
        channel: { permissionsFor: () => ({ has: () => true }) },
        content: "https://blocked.test/path",
        mentions: { users: { size: 0 }, roles: { size: 0 } },
        delete: async () => {}
      };
    }

    await security.inspectMessage(makeMessage("555555555555555551"));
    assert.equal(sent.length, 1);
    const firstId = sent[0].id;

    await security.inspectMessage(makeMessage("555555555555555552"));
    assert.equal(sent.length, 2);
    assert.equal(sent[0].deleted, true, "Previous bot alert is deleted only after a new alert is sent");
    assert.equal(security.getConfig(guildId).lastAlertMessageId, sent[1].id);

    failNextSend = true;
    await security.inspectMessage(makeMessage("555555555555555553"));
    assert.equal(sent.length, 2);
    assert.equal(sent[1].deleted, false, "A failed send must leave the previous alert intact");
    assert.equal(security.getConfig(guildId).lastAlertMessageId, sent[1].id);
    assert.equal(firstId, "alert-1");

    process.stdout.write("ON KING Security: latest-alert replacement and send-failure safety OK\n");
  } finally {
    process.chdir(originalDirectory);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
main().catch(error => {
  process.stderr.write(String(error.stack || error) + "\n");
  process.exitCode = 1;
});
