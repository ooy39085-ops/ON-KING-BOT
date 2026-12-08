"use strict";

const assert = require("node:assert/strict");
const { PermissionFlagsBits } = require("discord.js");
const { isPrivateReportChannel, REPORT_COOLDOWN_MS } = require("../arthur-security");

const botMember = { id: "bot" };
const ownerId = "owner";
const everyone = { id: "everyone" };
const adminRole = { id: "admin-role", permissions: { has: permission =>
  permission === PermissionFlagsBits.Administrator || permission === PermissionFlagsBits.ManageGuild
} };
const ordinaryRole = { id: "member-role", permissions: { has: () => false } };
const guild = {
  ownerId,
  roles: { everyone, cache: new Map([[adminRole.id, adminRole], [ordinaryRole.id, ordinaryRole]]) },
  members: { me: botMember }
};
const permissionSet = values => ({ has: permission =>
  Array.isArray(permission) ? permission.every(item => values.includes(item)) : values.includes(permission)
});
function channel({ everyoneCanView = false, overrides = [] } = {}) {
  return {
    isTextBased: () => true,
    send: async () => {},
    permissionOverwrites: { cache: new Map(overrides.map((item, index) => [String(index), item])) },
    permissionsFor(subject) {
      if (subject === everyone) return permissionSet(everyoneCanView ? [PermissionFlagsBits.ViewChannel] : []);
      if (subject === botMember) return permissionSet([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
      return permissionSet([]);
    }
  };
}
const viewAllow = { has: permission => permission === PermissionFlagsBits.ViewChannel };
const memberOverride = id => ({ type: 1, id, allow: viewAllow });
const roleOverride = id => ({ type: 0, id, allow: viewAllow });

assert.equal(REPORT_COOLDOWN_MS, 60_000, "Arthur Security report cooldown must be defined");
assert.equal(isPrivateReportChannel(channel(), guild, "bot"), true, "private channel with bot access should pass");
assert.equal(isPrivateReportChannel(channel({ everyoneCanView: true }), guild, "bot"), false, "public channel must fail closed");
assert.equal(isPrivateReportChannel(channel({ overrides: [memberOverride("other-member")] }), guild, "bot"), false, "ordinary member access must fail closed");
assert.equal(isPrivateReportChannel(channel({ overrides: [roleOverride(ordinaryRole.id)] }), guild, "bot"), false, "ordinary role access must fail closed");
assert.equal(isPrivateReportChannel(channel({ overrides: [roleOverride(adminRole.id)] }), guild, "bot"), true, "admin role access is allowed");
assert.equal(isPrivateReportChannel(channel({ overrides: [memberOverride(ownerId)] }), guild, "bot"), true, "guild owner access is allowed");
assert.equal(isPrivateReportChannel(channel({ overrides: [memberOverride("bot")] }), guild, "bot"), true, "bot member access is allowed");

console.log("Arthur Security regression checks passed");
