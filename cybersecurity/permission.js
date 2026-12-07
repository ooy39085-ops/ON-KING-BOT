"use strict";
const { PermissionFlagsBits } = require("discord.js");
function isCyberAdmin(member, config) {
  if (!member) return false;
  if (config.adminIds.includes(member.id)) return true;
  if (member.guild?.ownerId === member.id) return true;
  return Boolean(member.permissions?.has(PermissionFlagsBits.ManageGuild));
}
module.exports = { isCyberAdmin };
