const fs = require("node:fs");
const path = require("node:path");
const {
  Client,
  GatewayIntentBits,
  ActivityType,
  Events,
  REST,
  Routes,
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  AttachmentBuilder
} = require("discord.js");

const { restoreVoicePresence, setPermanentVoiceChannel } = require("./voice-presence");
const { startDashboardApi } = require("./dashboard-api");
const cupid = require("./cupid");
const { createArthurAI } = require("./arthur-ai");
const { recordAdminAuditEvent, getAdminAuditEvents } = require("./admin-audit");
const { renderAdminActivityCard } = require("./admin-audit-card");
const token = process.env.DISCORD_BOT_TOKEN;
const syncSecret = process.env.DISCORD_SYNC_SECRET;
const supabaseUrl = (process.env.SUPABASE_URL || "https://alfaddeavpefqobspvxt.supabase.co").replace(/\/$/, "");
const syncUrl = `${supabaseUrl}/functions/v1/discord-member-sync`;
const CONFIG_PATH = path.join(process.cwd(), "sweet-match-config.json");
const SEARCH_TIMEOUT_MS = 3 * 60 * 1000;
const searchQueues = new Map();       // guildId -> [{ userId, gender, preference, interaction, timer }]
const selections = new Map();         // userId -> { gender, preference }
const activeMatches = new Map();      // voiceChannelId -> { guildId, userIds, ended }
const activeUsers = new Map();        // userId -> voiceChannelId

let sweetSettings = {};
if (fs.existsSync(CONFIG_PATH)) {
  try {
    const savedSweetSettings = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (savedSweetSettings && typeof savedSweetSettings === "object" && !Array.isArray(savedSweetSettings)) sweetSettings = savedSweetSettings;
    else console.error("รูปแบบ sweet-match-config.json ไม่ถูกต้อง");
  } catch (error) { console.error("อ่านการตั้งค่า Sweet Match ไม่สำเร็จ:", error.message); }
}

if (!token) throw new Error("ไม่พบ DISCORD_BOT_TOKEN ใน Environment ของ Hostrix");
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildPresences, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildModeration]
});
const arthurAI = createArthurAI();
client.arthurAI = arthurAI;
client.cupid = cupid;

function saveSweetSettings() {
  const tempPath = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(sweetSettings, null, 2), "utf8");
  fs.renameSync(tempPath, CONFIG_PATH);
}
client.getSweetMatchSettings = guildId => ({ ...(sweetSettings[String(guildId)] || {}) });
client.setSweetMatchSettings = (guildId, settings) => {
  sweetSettings[String(guildId)] = { ...(sweetSettings[String(guildId)] || {}), ...(settings || {}) };
  saveSweetSettings();
  return client.getSweetMatchSettings(guildId);
};

const SWEET_ZONE_CHANNEL_LIMIT = 50;

async function getSweetZones(guild) {
  const baseId = sweetSettings[guild.id]?.categoryChannelId;
  if (!baseId) return [];
  await guild.channels.fetch().catch(() => null);
  const base = guild.channels.cache.get(baseId);
  if (!base || base.type !== ChannelType.GuildCategory) return [];
  return [...guild.channels.cache.values()]
    .filter(channel =>
      channel.type === ChannelType.GuildCategory &&
      (channel.id === baseId || /^💗 SWEET MATCH \d{2,}$/.test(channel.name))
    )
    .sort((a, b) => {
      if (a.id === baseId) return -1;
      if (b.id === baseId) return 1;
      return a.name.localeCompare(b.name, "en");
    });
}

async function getAvailableSweetZone(guild) {
  const zones = await getSweetZones(guild);
  if (!zones.length) return null;

  const available = zones.find(zone => zone.children.cache.size < SWEET_ZONE_CHANNEL_LIMIT);
  if (available) return available;

  const baseId = sweetSettings[guild.id]?.categoryChannelId;
  const base = guild.channels.cache.get(baseId);
  const usedNumbers = zones
    .map(zone => Number(zone.name.match(/^💗 SWEET MATCH (\d{2,})$/)?.[1] || 1))
    .filter(Number.isFinite);
  const nextNumber = Math.max(1, ...usedNumbers) + 1;

  try {
    const newZone = await guild.channels.create({
      name: `💗 SWEET MATCH ${String(nextNumber).padStart(2, "0")}`,
      type: ChannelType.GuildCategory,
      permissionOverwrites: base.permissionOverwrites.cache.map(overwrite => ({
        id: overwrite.id,
        allow: overwrite.allow,
        deny: overwrite.deny,
        type: overwrite.type
      })),
      position: base.rawPosition + zones.length,
      reason: "สร้างโซนใหม่อัตโนมัติเมื่อโซน ON KING SWEET MATCH เต็ม"
    });

    const panelId = sweetSettings[guild.id]?.panelChannelId;
    const panel = panelId
      ? guild.channels.cache.get(panelId) || await guild.channels.fetch(panelId).catch(() => null)
      : null;
    if (panel?.isTextBased()) {
      const fullZone = zones[zones.length - 1];
      const activeMembersInFullZone = [...fullZone.children.cache.values()]
        .filter(channel => channel.type === ChannelType.GuildVoice && channel.name.startsWith("💗・"))
        .reduce((total, channel) => total + channel.members.size, 0);
      await panel.send({
        embeds: [new EmbedBuilder()
          .setColor(0xD4AF37)
          .setTitle("💗 ON KING SWEET MATCH • เปิดโซนใหม่")
          .setDescription([
            `โซน ${fullZone.name} เต็มแล้ว (${fullZone.children.cache.size}/${SWEET_ZONE_CHANNEL_LIMIT} ช่องย่อย)`,
            `สมาชิกที่กำลังใช้งานในโซน: ${activeMembersInFullZone} คน`,
            `ระบบสร้างโซนใหม่ ${newZone.name} ให้อัตโนมัติแล้วครับ`
          ].join("\n"))
          .setFooter({ text: "ON KING COMMUNITY • Sweet Match" })
          .setTimestamp()]
      }).catch(() => {});
    }
    return newZone;
  } catch (error) {
    console.error("สร้างโซน Sweet Match เพิ่มไม่สำเร็จ:", error);
    return null;
  }
}

function getQueue(guildId) {
  if (!searchQueues.has(guildId)) searchQueues.set(guildId, []);
  return searchQueues.get(guildId);
}

function isCompatible(a, b) {
  const accepts = (preference, gender) => preference === "any" || preference === gender;
  return accepts(a.preference, b.gender) && accepts(b.preference, a.gender);
}

function genderLabel(value) {
  return ({ male: "ชาย", female: "หญิง", unspecified: "ไม่ระบุ" })[value] || "ไม่ระบุ";
}

function preferenceLabel(value) {
  return ({ male: "ชาย", female: "หญิง", any: "ไม่จำกัดเพศ" })[value] || "ไม่จำกัดเพศ";
}

function selectionComponents(userId, selection = {}) {
  const genderOptions = [
    { label: "ชาย", value: "male", description: "ระบุเพศของตัวเองเป็นชาย" },
    { label: "หญิง", value: "female", description: "ระบุเพศของตัวเองเป็นหญิง" },
    { label: "ไม่ระบุ", value: "unspecified", description: "ไม่ต้องการระบุเพศของตัวเอง" }
  ].map(option => ({ ...option, default: selection.gender === option.value }));

  const preferenceOptions = [
    { label: "ชาย", value: "male", description: "ต้องการพบผู้ชาย" },
    { label: "หญิง", value: "female", description: "ต้องการพบผู้หญิง" },
    { label: "ไม่จำกัดเพศ", value: "any", description: "เปิดรับทุกเพศ รวมถึงผู้ไม่ระบุเพศ" }
  ].map(option => ({ ...option, default: selection.preference === option.value }));

  const genderMenu = new StringSelectMenuBuilder()
    .setCustomId(`sm_gender:${userId}`)
    .setPlaceholder("เลือกเพศของตัวเอง")
    .addOptions(genderOptions);

  const preferenceMenu = new StringSelectMenuBuilder()
    .setCustomId(`sm_preference:${userId}`)
    .setPlaceholder("เลือกเพศที่ต้องการพบ")
    .addOptions(preferenceOptions);

  return [
    new ActionRowBuilder().addComponents(genderMenu),
    new ActionRowBuilder().addComponents(preferenceMenu)
  ];
}

function createPanelEmbed() {
  return new EmbedBuilder()
    .setColor(0xD4AF37)
    .setTitle("👑 ON KING SWEET MATCH")
    .setDescription([
      "เลือกเพศของตัวเองและเพศที่ต้องการพบก่อน จากนั้นอยู่ในห้องเสียงใดก็ได้เพื่อเริ่มค้นหาอัตโนมัติ",
      "",
      "• เลือกเพศของตัวเองและเพศที่ต้องการพบ",
      "• ระบบจับคู่เมื่อเงื่อนไขตรงกันทั้งสองฝ่าย",
      "• ค้นหาสูงสุด 3 นาที หากไม่พบคู่ ระบบยกเลิกให้อัตโนมัติ",
      "• เมื่อพบคู่ จะสร้างห้องเสียงส่วนตัวให้คุยได้ไม่จำกัดเวลา",
      "• หากฝ่ายใดออกจากห้อง ระบบจะแจ้งอีกฝ่ายและปิดห้อง",
      "",
      "หมายเหตุ: สามารถอยู่ห้องเสียงใดก็ได้ในเซิร์ฟเวอร์เพื่อเริ่มค้นหาอัตโนมัติ"
    ].join("\n"))
    .setFooter({ text: "ON KING COMMUNITY • Sweet Match" });
}

async function restoreActiveMatches(guild) {
  const zones = await getSweetZones(guild);
  for (const category of zones) {
    for (const channel of category.children.cache.values()) {
      if (channel.type !== ChannelType.GuildVoice || !channel.name.startsWith("💗・")) continue;
      const ids = [...channel.members.keys()];

      if (ids.length !== 2) {
        if (ids.length === 1) {
          try {
            const remaining = await client.users.fetch(ids[0]);
            await remaining.send("💛 อีกฝ่ายออกจากห้องระหว่างที่บอทหยุดทำงาน การจับคู่ ON KING SWEET MATCH จึงสิ้นสุดลงครับ");
          } catch {}
        }
        await channel.delete("ล้างห้อง Sweet Match ที่ไม่ครบสองสมาชิกหลังบอทเริ่มทำงาน").catch(() => {});
        continue;
      }

      activeMatches.set(channel.id, { guildId: guild.id, userIds: ids, ended: false });
      for (const id of ids) activeUsers.set(id, channel.id);
    }
  }
}

async function sendPanel(channel) {
  await channel.send({
    embeds: [createPanelEmbed()],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("sm_start")
          .setLabel("เริ่มจับคู่")
          .setEmoji("💛")
          .setStyle(ButtonStyle.Primary)
      )
    ]
  });
}

async function removeFromQueue(guildId, userId) {
  const queue = getQueue(guildId);
  const index = queue.findIndex(entry => entry.userId === userId);
  if (index < 0) return null;
  const [entry] = queue.splice(index, 1);
  clearInterval(entry.timer);
  return entry;
}

async function endMatch(channelId, reason, leaverId = null) {
  const match = activeMatches.get(channelId);
  if (!match || match.ended) return;
  match.ended = true;
  activeMatches.delete(channelId);

  for (const userId of match.userIds) activeUsers.delete(userId);

  const otherIds = leaverId
    ? match.userIds.filter(id => id !== leaverId)
    : match.userIds;

  const guild = client.guilds.cache.get(match.guildId);
  for (const userId of otherIds) {
    try {
      const user = await client.users.fetch(userId);
      await user.send(reason);
    } catch (error) {
      console.warn(`ส่ง DM แจ้งผล Sweet Match ให้ ${userId} ไม่สำเร็จ:`, error.message);
    }
  }

  if (guild) {
    const channel = guild.channels.cache.get(channelId)
      || await guild.channels.fetch(channelId).catch(() => null);
    if (channel) {
      await channel.delete("จบการจับคู่ ON KING SWEET MATCH").catch(error => {
        console.error("ลบห้อง Sweet Match ไม่สำเร็จ:", error.message);
      });
    }
  }
}

async function tryMatch(guild, newEntry) {
  const queue = getQueue(guild.id);
  const partnerIndex = queue.findIndex(entry =>
    entry.userId !== newEntry.userId && isCompatible(newEntry, entry)
  );
  if (partnerIndex < 0) return false;

  const [partner] = queue.splice(partnerIndex, 1);
  clearInterval(partner.timer);
  const current = await removeFromQueue(guild.id, newEntry.userId);
  if (!current) {
    queue.push(partner);
    return false;
  }

  const firstMember = await guild.members.fetch(current.userId).catch(() => null);
  const secondMember = await guild.members.fetch(partner.userId).catch(() => null);

  if (!firstMember || !secondMember ||
      !firstMember.voice.channelId ||
      !secondMember.voice.channelId) {
    const message = "การจับคู่ยกเลิก เพราะสมาชิกคนใดคนหนึ่งออกจากห้องเสียงรอจับคู่ กรุณากลับเข้าห้องรอแล้วเริ่มใหม่";
    await current.interaction.editReply({ content: message, components: [] }).catch(() => {});
    await partner.interaction.editReply({ content: message, components: [] }).catch(() => {});
    return true;
  }

  const category = await getAvailableSweetZone(guild);
  if (!category) {
    const message = "ไม่สามารถหาโซน Sweet Match หรือสร้างโซนใหม่ได้แล้วครับ กรุณาแจ้งแอดมินตรวจสอบจำนวนช่องของเซิร์ฟเวอร์และสิทธิ์ Manage Channels";
    await current.interaction.editReply({ content: message, components: [] }).catch(() => {});
    await partner.interaction.editReply({ content: message, components: [] }).catch(() => {});
    return true;
  }

  let voiceChannel;
  try {
    const safeChannelPart = (value) => String(value || "member")
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N}_ -]/gu, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 35) || "member";
    const firstRoomName = safeChannelPart(firstMember.displayName || firstMember.user.username);
    const secondRoomName = safeChannelPart(secondMember.displayName || secondMember.user.username);
    voiceChannel = await guild.channels.create({
      name: `💗・${firstRoomName} ♡ ${secondRoomName}`.slice(0, 100),
      type: ChannelType.GuildVoice,
      parent: category.id,
      userLimit: 2,
      permissionOverwrites: [
        {
          id: guild.roles.everyone.id,
          deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect]
        },
        {
          id: client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers
          ]
        },
        {
          id: current.userId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.Stream
          ]
        },
        {
          id: partner.userId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.Stream
          ]
        }
      ],
      reason: "สร้างห้องส่วนตัวสำหรับ ON KING SWEET MATCH"
    });

    activeMatches.set(voiceChannel.id, {
      guildId: guild.id,
      userIds: [current.userId, partner.userId],
      ended: false
    });
    activeUsers.set(current.userId, voiceChannel.id);
    activeUsers.set(partner.userId, voiceChannel.id);

    await firstMember.voice.setChannel(voiceChannel);
    await secondMember.voice.setChannel(voiceChannel);

    await current.interaction.editReply({
      content: `💛 พบคู่แล้ว! ย้ายคุณเข้าห้องเสียงส่วนตัว ${voiceChannel} เรียบร้อย คุยกันได้ไม่จำกัดเวลาครับ`,
      components: []
    }).catch(() => {});
    await partner.interaction.editReply({
      content: `💛 พบคู่แล้ว! ย้ายคุณเข้าห้องเสียงส่วนตัว ${voiceChannel} เรียบร้อย คุยกันได้ไม่จำกัดเวลาครับ`,
      components: []
    }).catch(() => {});
    return true;
  } catch (error) {
    console.error("สร้างห้องหรือย้ายสมาชิก Sweet Match ไม่สำเร็จ:", error);
    if (voiceChannel) await voiceChannel.delete("ยกเลิกการสร้างห้อง Sweet Match").catch(() => {});
    activeMatches.delete(voiceChannel?.id);
    activeUsers.delete(current.userId);
    activeUsers.delete(partner.userId);
    const message = "จับคู่ได้แล้วแต่สร้างห้องเสียงไม่สำเร็จ กรุณาตรวจสอบสิทธิ์บอท (Manage Channels และ Move Members) แล้วลองใหม่";
    await current.interaction.editReply({ content: message, components: [] }).catch(() => {});
    await partner.interaction.editReply({ content: message, components: [] }).catch(() => {});
    return true;
  }
}

async function beginSearch(interaction, selection) {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.editReply({ content: "ระบบนี้ใช้งานได้ภายในเซิร์ฟเวอร์ ON KING เท่านั้น", components: [] });
    return;
  }
  const searchingMember = await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!searchingMember?.voice?.channelId) {
    await interaction.editReply({
      content: "กรุณาเข้าห้องเสียงใดก็ได้ในเซิร์ฟเวอร์ก่อนเริ่มค้นหาคู่ครับ",
      components: []
    });
    return;
  }
  if (activeUsers.has(interaction.user.id)) {
    await interaction.editReply({ content: "คุณกำลังอยู่ในห้อง Sweet Match อยู่แล้วครับ", components: [] });
    return;
  }

  const existing = getQueue(guild.id).some(entry => entry.userId === interaction.user.id);
  if (existing) {
    await interaction.editReply({ content: "คุณกำลังค้นหาคู่อยู่แล้วครับ", components: [] });
    return;
  }

  const entry = {
    userId: interaction.user.id,
    gender: selection.gender,
    preference: selection.preference,
    interaction,
    timer: null
  };

  const queue = getQueue(guild.id);
  queue.push(entry);
  entry.expiresAt = Date.now() + SEARCH_TIMEOUT_MS;
  const cancelRow = () => [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("sm_cancel")
        .setLabel("ยกเลิกการค้นหา")
        .setStyle(ButtonStyle.Danger)
    )
  ];
  await interaction.editReply({
    content: "🔎 กำลังค้นหาคู่ที่ตรงกันทั้งสองฝ่าย... เหลือเวลา 3:00 นาที",
    components: cancelRow()
  });

  entry.timer = setInterval(async () => {
    const remaining = Math.max(0, entry.expiresAt - Date.now());
    if (remaining <= 0) {
      clearInterval(entry.timer);
      const removed = await removeFromQueue(guild.id, entry.userId);
      if (!removed) return;
      await entry.interaction.editReply({
        content: "⌛ ครบ 3 นาทีแล้วยังไม่พบคู่ที่ตรงกัน ระบบยกเลิกการค้นหาให้แล้วครับ",
        components: []
      }).catch(() => {});
      return;
    }
    const minutes = Math.floor(remaining / 60000);
    const seconds = Math.floor((remaining % 60000) / 1000);
    await entry.interaction.editReply({
      content: "🔎 กำลังค้นหาคู่ที่ตรงกันทั้งสองฝ่าย... เหลือเวลา " + minutes + ":" + String(seconds).padStart(2, "0") + " นาที",
      components: cancelRow()
    }).catch(() => {});
  }, 10000);

  await tryMatch(guild, entry);
}

const commands = [
  new SlashCommandBuilder()
    .setName("set-airoom")
    .setDescription("ตั้งค่าห้องแชท ARTHUR AI")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption(option => option.setName("channel").setDescription("เลือกห้องแชท AI").addChannelTypes(ChannelType.GuildText).setRequired(true))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("check")
    .setNameLocalizations({ th: "เช็ค" })
    .setDescription("ตรวจสอบประวัติการย้ายสมาชิกระหว่างห้องเสียง")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .toJSON(),
  new SlashCommandBuilder()
    .setName("ping")
    .setDescription("ตรวจสอบว่า ON KING BOT ทำงานปกติหรือไม่")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("voice-room")
    .setNameLocalizations({ th: "ตั้งห้องออน" })
    .setDescription("ตั้งค่าห้องเสียงประจำของ ON KING BOT")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption(option =>
      option
        .setName("channel")
        .setNameLocalizations({ th: "ห้องเสียง" })
        .setDescription("เลือกห้องเสียงที่ต้องการให้บอทออนประจำ")
        .addChannelTypes(ChannelType.GuildVoice)
        .setRequired(true)
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName("sweetmatch")
    .setDescription("เริ่มจับคู่และตั้งค่า ON KING SWEET MATCH")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(subcommand =>
      subcommand
        .setName("setup")
        .setDescription("ตั้งค่าห้องแผงจับคู่และหมวดหมู่ห้องเสียง")
        .addChannelOption(option =>
          option
            .setName("panel_channel")
            .setDescription("ห้องข้อความสำหรับวางปุ่มเริ่มจับคู่")
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
        .addChannelOption(option =>
          option
            .setName("voice_category")
            .setDescription("หมวดหมู่ที่จะใช้สร้างห้องเสียงส่วนตัว")
            .addChannelTypes(ChannelType.GuildCategory)
            .setRequired(true)
        )
    )
    .addSubcommand(subcommand =>
      subcommand
        .setName("panel")
        .setDescription("ส่งแผงปุ่มเริ่มจับคู่ไปยังห้องที่ตั้งค่าไว้")
    )
    .toJSON(),
  ...cupid.commands,
];

const rest = new REST({ version: "10" }).setToken(token);

async function registerGuildCommands(guildId, guildName = guildId) {
  try {
    await rest.put(
      Routes.applicationGuildCommands(client.user.id, guildId),
      { body: commands }
    );
    console.log(`ส่งคำสั่งไป Discord สำเร็จ: ${guildName} (Guild ID: ${guildId}, App ID: ${client.user.id})`);
    try {
      const registeredCommands = await rest.get(
        Routes.applicationGuildCommands(client.user.id, guildId)
      );
      console.log(`ตรวจสอบคำสั่งบน Discord ของ ${guildName}: ${registeredCommands.map(command => "/" + command.name).join(", ") || "ไม่พบคำสั่ง"}`);
    } catch (verifyError) {
      console.error(`ตรวจสอบรายการคำสั่งบน Discord ไม่สำเร็จ (${guildName}):`, verifyError);
    }
  } catch (error) {
    console.error(`ลงทะเบียนคำสั่งไม่สำเร็จ (${guildName}):`, error);
  }
}

function memberToPayload(member) {
  const guild = member.guild;
  const roles = member.roles.cache
    .filter(role => role.id !== guild.id)
    .map(role => ({
      id: role.id,
      name: role.name,
      color: role.hexColor,
      position: role.position,
      icon: typeof role.iconURL === "function" ? role.iconURL({ size: 64 }) : null
    }));

  return {
    discord_user_id: member.user.id,
    username: member.user.username,
    global_name: member.user.globalName || null,
    display_name: member.displayName || member.user.username,
    nickname: member.nickname || null,
    avatar_url: member.user.displayAvatarURL({ extension: "png", size: 256 }),
    is_bot: member.user.bot,
    is_in_guild: true,
    role_ids: roles.map(role => role.id),
    roles,
    joined_at: member.joinedAt ? member.joinedAt.toISOString() : null
  };
}

async function sendMemberBatch(guildId, members) {
  if (!syncSecret) {
    console.warn("ยังไม่ได้ตั้ง DISCORD_SYNC_SECRET ใน Hostrix — ข้ามการซิงก์ข้อมูล");
    return false;
  }

  try {
    const response = await fetch(syncUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": process.env.SUPABASE_PUBLISHABLE_KEY,
        "x-onking-sync-secret": syncSecret
      },
      body: JSON.stringify({
        guild_id: guildId,
        members: members.map(memberToPayload)
      })
    });

    if (!response.ok) {
      const details = await response.text();
      console.error("ซิงก์สมาชิกไม่สำเร็จ:", response.status, details.slice(0, 300));
      return false;
    }

    const result = await response.json();
    console.log(`ซิงก์สมาชิกสำเร็จ ${result.received} คน`);
    return true;
  } catch (error) {
    const cause = error?.cause;
    console.error("เชื่อมต่อ Supabase ไม่สำเร็จ:", {
      name: error?.name || "UnknownError",
      message: error?.message || String(error),
      code: error?.code || cause?.code || null,
      causeName: cause?.name || null,
      causeMessage: cause?.message || null,
      causeCode: cause?.code || null,
      syscall: cause?.syscall || error?.syscall || null,
      hostname: cause?.hostname || error?.hostname || null,
      stack: typeof error?.stack === "string"
        ? error.stack.split("\n").slice(0, 5).join("\n")
        : null
    });
    return false;
  }
}

async function syncAllGuildMembers(guild) {
  if (!syncSecret) {
    console.warn("ยังไม่ได้ตั้ง DISCORD_SYNC_SECRET — ยังไม่เริ่มซิงก์สมาชิก");
    return;
  }

  try {
    console.log(`กำลังดึงรายชื่อสมาชิกจาก ${guild.name}...`);
    const members = await guild.members.fetch();
    const list = [...members.values()];
    console.log(`พบสมาชิก ${list.length} คน กำลังส่งข้อมูลไป Supabase...`);

    const batchSize = 100;
    for (let i = 0; i < list.length; i += batchSize) {
      const ok = await sendMemberBatch(guild.id, list.slice(i, i + batchSize));
      if (!ok) break;
      if (i + batchSize < list.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
  } catch (error) {
    console.error("ดึงหรือซิงก์รายชื่อสมาชิกไม่สำเร็จ:", error.message);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  await cupid.restore(readyClient);
  console.log(`ON KING BOT ONLINE: ${readyClient.user.tag}`);

  readyClient.user.setPresence({
    activities: [{ name: "ON KING COMMUNITY", type: ActivityType.Watching }],
    status: "online"
  });

  await restoreVoicePresence(readyClient);

  const guilds = [...readyClient.guilds.cache.values()];
  if (guilds.length === 0) {
    console.warn("บอทยังไม่พบเซิร์ฟเวอร์ Discord ที่เข้าร่วม");
    return;
  }

  for (const guild of guilds) {
    await restoreActiveMatches(guild);
    await registerGuildCommands(guild.id, guild.name);
    await syncAllGuildMembers(guild);
  }
});

client.on(Events.GuildCreate, async (guild) => {
  if (client.user) {
    await registerGuildCommands(guild.id, guild.name);
    await syncAllGuildMembers(guild);
  }
});

client.on(Events.GuildMemberAdd, async (member) => {
  await sendMemberBatch(member.guild.id, [member]);
});

client.on(Events.GuildMemberUpdate, async (_oldMember, newMember) => {
  await sendMemberBatch(newMember.guild.id, [newMember]);
});

client.on(Events.GuildMemberRemove, async (member) => {
  const queued = await removeFromQueue(member.guild.id, member.id);
  if (queued) {
    await queued.interaction.editReply({
      content: "การค้นหาถูกยกเลิก เพราะสมาชิกออกจากเซิร์ฟเวอร์ครับ",
      components: []
    }).catch(() => {});
  }

  for (const [channelId, match] of activeMatches.entries()) {
    if (match.guildId === member.guild.id && match.userIds.includes(member.id)) {
      await endMatch(
        channelId,
        "💛 อีกฝ่ายออกจากเซิร์ฟเวอร์ การจับคู่ ON KING SWEET MATCH จึงสิ้นสุดลงครับ",
        member.id
      );
    }
  }

  if (!syncSecret) return;
  const payload = memberToPayload(member);
  payload.is_in_guild = false;

  try {
    const response = await fetch(syncUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-onking-sync-secret": syncSecret
      },
      body: JSON.stringify({
        guild_id: member.guild.id,
        members: [payload]
      })
    });
    if (!response.ok) {
      console.error("อัปเดตสถานะสมาชิกที่ออกจากเซิร์ฟเวอร์ไม่สำเร็จ:", response.status);
    }
  } catch (error) {
    console.error("ส่งสถานะสมาชิกที่ออกจากเซิร์ฟเวอร์ไม่สำเร็จ:", error.message);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (await cupid.handle(interaction)) return;

    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "check") {
        const permissions = interaction.memberPermissions;
        const allowed = permissions?.has(PermissionFlagsBits.Administrator) || permissions?.has(PermissionFlagsBits.ManageGuild) || permissions?.has(PermissionFlagsBits.ManageMessages);
        if (!allowed) { await interaction.reply({ content: "คำสั่งนี้สำหรับแอดมินและผู้ดูแลเท่านั้นครับ", ephemeral: true }); return; }
        const rows = getAdminAuditEvents(interaction.guildId, { type: "all", limit: 100 })
          .filter(row => row.type === "admin" || row.type === "voice_move" || row.executorId)
          .slice(0, 10);
        if (!rows.length) { await interaction.reply({ content: "ยังไม่พบประวัติการดำเนินการของแอดมินครับ ระบบจะเริ่มเก็บตั้งแต่บอทเวอร์ชันนี้ทำงาน", ephemeral: true }); return; }
        const lines = rows.map((row, index) => {
          const when = new Date(row.at).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "medium" });
          const target = row.memberTag || "รายการที่เกี่ยวข้อง";
          const detail = row.type === "voice_move"
            ? "จากห้อง: " + (row.fromChannelName || "ไม่ทราบห้อง") + " → ไปห้อง: " + (row.toChannelName || "ไม่ทราบห้อง")
            : (row.details || row.reason || "ไม่มีรายละเอียดเพิ่มเติม");
          return ["**" + (index + 1) + ". " + (row.action || "กิจกรรมแอดมิน") + "**", "ผู้ดำเนินการ: " + (row.executorTag || "ไม่พบข้อมูล"), "เป้าหมาย: " + target, detail.slice(0, 260), "เวลา: " + when].join("\n");
        });
        await interaction.reply({ content: "👑 **ON KING • ประวัติการทำงานของแอดมิน (10 รายการล่าสุด)**\n\n" + lines.join("\n\n").slice(0, 1850), ephemeral: true });
        return;
      }
      if (interaction.commandName === "set-airoom") {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
          await interaction.reply({ content: "คำสั่งนี้สำหรับแอดมินที่มีสิทธิ์ Manage Server เท่านั้นครับ", ephemeral: true });
          return;
        }
        const selectedChannel = interaction.options.getChannel("channel", true);
        try {
          arthurAI.setChannel(selectedChannel.id);
          await interaction.reply({ content: `ตั้งค่าห้อง ARTHUR AI สำเร็จแล้วครับ 👑\\nอาเธอร์จะตอบข้อความในห้อง ${selectedChannel} เท่านั้น`, ephemeral: true });
        } catch (error) {
          console.error("ตั้งค่าห้อง ARTHUR ไม่สำเร็จ:", {
            name: error?.name || "UnknownError",
            message: error?.message || String(error),
            channelId: selectedChannel?.id || null,
            guildId: interaction.guildId || null,
            stack: typeof error?.stack === "string"
              ? error.stack.split("\n").slice(0, 6).join("\n")
              : null
          });
          await interaction.reply({
            content: "ตั้งค่าห้อง ARTHUR ไม่สำเร็จ: " + (error?.message || "เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ") + "\nกรุณาส่งข้อความนี้ให้ผู้ดูแลตรวจสอบครับ",
            ephemeral: true
          });
        }
        return;
      }
      if (interaction.commandName === "ping") {
        const latency = Math.round(client.ws.ping);
        await interaction.reply(
          `🏓 Pong! ON KING BOT ทำงานปกติ\nWebSocket Latency: ${latency} ms`
        );
        return;
      }

      if (interaction.commandName === "voice-room" || interaction.commandName === "ตั้งห้องออน") {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
          await interaction.reply({ content: "คำสั่งนี้สำหรับแอดมินที่มีสิทธิ์ Manage Server เท่านั้นครับ", ephemeral: true });
          return;
        }
        const selectedChannel = interaction.options.getChannel("channel", true);
        try {
          const savedChannel = await setPermanentVoiceChannel(client, interaction.guildId, selectedChannel.id);
          await interaction.reply({
            content: `ตั้งห้องเสียงประจำสำเร็จแล้วครับ 👑\nON KING BOT จะออนที่ ${savedChannel} และจะพยายามกลับเข้าห้องเดิมหลังรีสตาร์ตหรือหลุดจากห้องครับ`,
            ephemeral: true
          });
        } catch (error) {
          await interaction.reply({ content: `ตั้งห้องเสียงไม่สำเร็จ: ${error.message}`, ephemeral: true });
        }
        return;
      }
      if (interaction.commandName === "sweetmatch") {
        const subcommand = interaction.options.getSubcommand();

        if (
          ["setup", "panel"].includes(subcommand) &&
          !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
        ) {
          await interaction.reply({
            content: "คำสั่งนี้สำหรับแอดมินที่มีสิทธิ์ Manage Server เท่านั้นครับ",
            ephemeral: true
          });
          return;
        }

        if (subcommand === "setup") {
          const panelChannel = interaction.options.getChannel("panel_channel");
          const category = interaction.options.getChannel("voice_category");
          const me = await interaction.guild.members.fetchMe();
          const panelPermissions = panelChannel.permissionsFor(me);
          const categoryPermissions = category.permissionsFor(me);

          if (!panelPermissions?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks
          ])) {
            await interaction.reply({
              content: "บอทต้องมีสิทธิ์ View Channel, Send Messages และ Embed Links ในห้องแผงจับคู่ครับ",
              ephemeral: true
            });
            return;
          }

          if (!categoryPermissions?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers
          ])) {
            await interaction.reply({
              content: "บอทต้องมีสิทธิ์ View Channel, Manage Channels และ Move Members ในหมวดหมู่ห้องเสียงครับ",
              ephemeral: true
            });
            return;
          }

          sweetSettings[interaction.guildId] = {
            ...(sweetSettings[interaction.guildId] || {}),
            panelChannelId: panelChannel.id,
            categoryChannelId: category.id
          };

          try {
            saveSweetSettings();
          } catch (error) {
            console.error("บันทึกการตั้งค่า Sweet Match ไม่สำเร็จ:", error);
            await interaction.reply({
              content: "บันทึกการตั้งค่าไม่ได้ กรุณาตรวจสอบว่า Hostrix อนุญาตให้บอทเขียนไฟล์ในโฟลเดอร์โปรเจกต์",
              ephemeral: true
            });
            return;
          }

          await interaction.reply({
            content: `บันทึกการตั้งค่าแล้วครับ\nห้องแผงจับคู่: ${panelChannel}\nหมวดหมู่ห้องเสียงส่วนตัว: ${category}\nสมาชิกสามารถค้นหาคู่จากห้องเสียงใดก็ได้\nกำลังส่งแผงปุ่มจับคู่...`,
            ephemeral: true
          });
          await sendPanel(panelChannel);
          return;
        }

        if (subcommand === "panel") {
          const panelChannelId = sweetSettings[interaction.guildId]?.panelChannelId;
          const panelChannel = panelChannelId
            ? interaction.guild.channels.cache.get(panelChannelId)
              || await interaction.guild.channels.fetch(panelChannelId).catch(() => null)
            : null;

          if (!panelChannel || panelChannel.type !== ChannelType.GuildText) {
            await interaction.reply({
              content: "ยังไม่ได้ตั้งค่าห้องแผงจับคู่ ใช้ /sweetmatch setup ก่อนครับ",
              ephemeral: true
            });
            return;
          }

          await sendPanel(panelChannel);
          await interaction.reply({ content: `ส่งแผงจับคู่ไปที่ ${panelChannel} แล้วครับ`, ephemeral: true });
          return;
        }
      }
    }

    if (interaction.isButton()) {
      if (interaction.customId === "sm_start") {
        if (!interaction.inGuild()) {
          await interaction.reply({ content: "ใช้ได้เฉพาะในเซิร์ฟเวอร์ครับ", ephemeral: true });
          return;
        }
        const current = selections.get(interaction.user.id) || {};
        selections.set(interaction.user.id, current);
        await interaction.reply({
          content: "เลือกเพศของตัวเองและเพศที่ต้องการพบครับ เมื่อเลือกครบแล้ว หากอยู่ในห้องเสียงใดก็ได้จะเริ่มค้นหาอัตโนมัติ หรือเลือกไว้ก่อนแล้วค่อยเข้าห้องเสียงก็ได้ครับ",
          components: selectionComponents(interaction.user.id, current),
          ephemeral: true
        });
        return;
      }

      if (interaction.customId === "sm_submit") {
        const selection = selections.get(interaction.user.id);
        if (!selection?.gender || !selection?.preference) {
          await interaction.reply({ content: "กรุณาเลือกข้อมูลให้ครบทั้งสองรายการก่อนครับ", ephemeral: true });
          return;
        }
        if (activeUsers.has(interaction.user.id)) {
          await interaction.reply({ content: "คุณกำลังอยู่ในห้อง Sweet Match อยู่แล้วครับ", ephemeral: true });
          return;
        }
        await interaction.deferUpdate();
        await beginSearch(interaction, selection);
        selections.delete(interaction.user.id);
        return;
      }

      if (interaction.customId === "sm_cancel") {
        const removed = await removeFromQueue(interaction.guildId, interaction.user.id);
        await interaction.update({
          content: removed ? "ยกเลิกการค้นหาคู่เรียบร้อยแล้วครับ" : "ตอนนี้คุณไม่ได้อยู่ในคิวค้นหาครับ",
          components: []
        });
        return;
      }
    }

    if (interaction.isStringSelectMenu()) {
      const [kind, ownerId] = interaction.customId.split(":");
      if (!["sm_gender", "sm_preference"].includes(kind)) return;
      if (ownerId !== interaction.user.id) {
        await interaction.reply({ content: "เมนูนี้เป็นของสมาชิกอีกคนครับ", ephemeral: true });
        return;
      }
      const selection = selections.get(ownerId) || {};
      if (kind === "sm_gender") selection.gender = interaction.values[0];
      if (kind === "sm_preference") selection.preference = interaction.values[0];
      selections.set(ownerId, selection);
      if (selection.gender && selection.preference) {
        const guild = interaction.guild || [...client.guilds.cache.values()].find(g => g.members.cache.has(ownerId));
        const member = guild ? await guild.members.fetch(ownerId).catch(() => null) : null;
        if (member?.voice?.channelId) {
          await interaction.deferUpdate();
          await beginSearch(interaction, selection);
          selections.delete(ownerId);
          return;
        }
        await interaction.update({
          content: "บันทึกการตั้งค่าเรียบร้อยครับ 💛 เมื่อคุณเข้าห้องเสียงใดก็ได้ในเซิร์ฟเวอร์ ระบบจะเริ่มค้นหาอัตโนมัติ",
          components: selectionComponents(ownerId, selection)
        });
        return;
      }
      await interaction.update({
        content: "เลือกเพศของตัวเองและเพศที่ต้องการพบให้ครบทั้งสองรายการครับ",
        components: selectionComponents(ownerId, selection)
      });
    }
  } catch (error) {
    console.error("ON KING interaction error:", {
      commandName: interaction.commandName || null,
      customId: interaction.customId || null,
      guildId: interaction.guildId || null,
      userId: interaction.user?.id || null,
      name: error?.name || "UnknownError",
      message: error?.message || String(error),
      stack: typeof error?.stack === "string"
        ? error.stack.split("\n").slice(0, 6).join("\n")
        : null
    });
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: "ระบบ ON KING ขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้งครับ",
        ephemeral: true
      }).catch(() => {});
    }
  }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  if (oldState.channelId && !newState.channelId) {
    const queued = await removeFromQueue(oldState.guild.id, oldState.id);
    if (queued) {
      await queued.interaction.editReply({
        content: "คุณออกจากห้องเสียงแล้ว ระบบจึงยกเลิกการค้นหาให้ครับ หากต้องการจับคู่อีกครั้งให้เข้าห้องเสียงใดก็ได้แล้วเริ่มใหม่",
        components: []
      }).catch(() => {});
    }
  }
  if (newState.channelId && oldState.channelId !== newState.channelId) {
    const selection = selections.get(newState.id);
    const queue = getQueue(newState.guild.id);
    const alreadySearching = queue.some(entry => entry.userId === newState.id);
    if (selection?.gender && selection?.preference && !activeUsers.has(newState.id) && !alreadySearching) {
      const member = newState.member || await newState.guild.members.fetch(newState.id).catch(() => null);
      if (member) {
        const dm = await member.send("💛 คุณเข้าห้องเสียงแล้ว ระบบกำลังเริ่มค้นหาคู่ ON KING SWEET MATCH อัตโนมัติครับ").catch(() => null);
        const autoInteraction = {
          guild: newState.guild,
          guildId: newState.guild.id,
          user: member.user,
          editReply: async payload => { if (dm) await dm.edit(payload).catch(() => {}); }
        };
        await beginSearch(autoInteraction, selection);
        selections.delete(newState.id);
      }
    }
  }
  if (!oldState.channelId || oldState.channelId === newState.channelId) return;
  const match = activeMatches.get(oldState.channelId);
  if (!match || !match.userIds.includes(oldState.id)) return;
  await endMatch(
    oldState.channelId,
    "💛 อีกฝ่ายออกจากห้องเสียงแล้ว การจับคู่ ON KING SWEET MATCH จึงสิ้นสุดลงครับ",
    oldState.id
  );
});

client.on(Events.ChannelDelete, (channel) => {
  if (activeMatches.has(channel.id)) {
    const match = activeMatches.get(channel.id);
    activeMatches.delete(channel.id);
    for (const userId of match.userIds) activeUsers.delete(userId);
  }
});


const DASHBOARD_SETTINGS_PATH = path.join(process.cwd(), "on-king-dashboard-settings.json");
const securityMessageWindows = new Map();
const securityRecentContents = new Map();
function readDashboardSettingsSafe() {
  try { const data = JSON.parse(fs.readFileSync(DASHBOARD_SETTINGS_PATH, "utf8")); return data && typeof data === "object" ? data : {}; }
  catch (error) { if (error.code !== "ENOENT") console.error("อ่าน Dashboard settings ไม่สำเร็จ:", error.message); return {}; }
}
async function sendConfiguredLog(guild, channelId, content) {
  if (!channelId) return;
  const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
  if (channel?.isTextBased() && typeof channel.send === "function") await channel.send({ content: String(content).slice(0, 1900), allowedMentions: { parse: [] } }).catch(error => console.warn("ส่ง Admin Log ไม่สำเร็จ:", error.message));
}

async function sendAdminActivityCard(guild, channelId, data) {
  if (!channelId) return;
  const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased() || typeof channel.send !== "function") return;
  const fetchMember = async id => id ? guild.members.fetch(id).catch(() => null) : null;
  const [executor, target] = await Promise.all([
    fetchMember(data.executorId),
    fetchMember(data.targetId)
  ]);
  const roleNames = member => member
    ? member.roles.cache.filter(role => role.id !== guild.id && !role.managed).map(role => role.name).join(" • ") || "ไม่มีชื่อยศ"
    : "—";
  const image = await renderAdminActivityCard({
    executorName: executor?.displayName || data.executorName || "ไม่ระบุ",
    executorRoles: roleNames(executor),
    targetName: target?.displayName || data.targetName || "ไม่ระบุ",
    targetRoles: roleNames(target),
    action: data.action,
    details: data.details,
    reason: data.reason,
    time: data.time
  });
  await channel.send({
    files: [new AttachmentBuilder(image, { name: "on-king-admin-activity.png" })],
    allowedMentions: { parse: [] }
  }).catch(error => console.warn("ส่งภาพ Admin Activity ไม่สำเร็จ:", error.message));
}
client.sendAdminActivityCard = sendAdminActivityCard;

async function handleOnKingSecurity(message) {
  if (!message.guild || message.author.bot || !message.member) return;
  const config = readDashboardSettingsSafe().security?.[message.guild.id];
  if (!config?.enabled || config.exemptChannelIds?.includes(message.channelId)) return;
  const member = message.member;
  if (member.permissions.has("Administrator") || member.permissions.has("ManageGuild")) return;
  const content = String(message.content || "");
  const links = content.match(/https?[:][/][/][^\s<>]+|discord[.]gg[/][^\s<>]+/gi) || [];
  const lower = content.toLowerCase();
  const shortDomains = ["bit.ly","tinyurl.com","t.co","rb.gy","is.gd","cutt.ly","shorturl.at"];
  const suspicious = ["grabify","iplogger","2no.co","yip.su","ps3cfw.com"];
  const blockedDomain = (config.blockedDomains || []).some(domain => lower.includes(domain.toLowerCase()));
  const invite = /discord\.(gg|com\/invite)\//i.test(content);
  const shortLink = shortDomains.some(domain => lower.includes(domain));
  const suspiciousLink = suspicious.some(domain => lower.includes(domain));
  const linkViolation = config.antiLink && links.length && (config.blockAllLinks || blockedDomain || (config.blockDiscordInvites && invite) || (config.blockShortLinks && shortLink) || (config.blockSuspiciousLinks && suspiciousLink));
  const now = Date.now();
  const key = message.guild.id + ":" + message.author.id;
  const history = (securityMessageWindows.get(key) || []).filter(time => now - time < Math.max(2, Number(config.windowSeconds) || 5) * 1000);
  history.push(now); securityMessageWindows.set(key, history);
  const duplicateKey = key + ":" + content.slice(0, 180);
  const duplicates = (securityRecentContents.get(duplicateKey) || []).filter(time => now - time < Math.max(2, Number(config.windowSeconds) || 5) * 1000);
  duplicates.push(now); securityRecentContents.set(duplicateKey, duplicates);
  const mentionCount = message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 1 : 0);
  const emojiCount = (content.match(/<a?:[a-zA-Z0-9_]+:\d+>/g) || []).length + (content.match(/[\p{Extended_Pictographic}]/gu) || []).length;
  const spamViolation = config.antiSpam && (
    history.length > Math.max(2, Number(config.maxMessages) || 5) ||
    (content && duplicates.length >= Math.max(2, Number(config.maxDuplicate) || 3)) ||
    mentionCount > Math.max(1, Number(config.maxMentions) || 5) ||
    emojiCount > Math.max(1, Number(config.maxEmoji) || 10)
  );
  if (!linkViolation && !spamViolation) return;
  const me = await message.guild.members.fetchMe().catch(() => null);
  if (me?.permissionsIn(message.channel).has("ManageMessages")) await message.delete().catch(() => {});
  if (config.dmNotice) await message.author.send("ข้อความของคุณถูก ON KING SECURITY ตรวจพบและลบในเซิร์ฟเวอร์ " + message.guild.name + " กรุณาหลีกเลี่ยงลิงก์ที่ไม่อนุญาตหรือการส่งข้อความถี่เกินไป").catch(() => {});
  await sendConfiguredLog(message.guild, config.alertChannelId, "🛡️ ON KING SECURITY\nตรวจพบ: " + (linkViolation ? "ลิงก์ที่ไม่อนุญาต" : "พฤติกรรมสแปม") + "\nสมาชิก: " + message.author.tag + " (" + message.author.id + ")\nห้อง: #" + message.channel.name + "\nข้อความ: " + content.slice(0, 700));
}
client.on(Events.MessageDelete, async message => {
  if (!message.guild || !message.author || message.author.bot) return;
  recordAdminAuditEvent(message.guild.id, { type: "chat", action: "ลบข้อความ", memberId: message.author.id, memberTag: message.author.tag, channelId: message.channel?.id || "", channelName: message.channel?.name || "", details: String(message.content || "(ไม่มีเนื้อหาใน cache)").slice(0, 450) });
  const config = readDashboardSettingsSafe().adminLogs?.[message.guild.id];
  if (config?.enabled && config.messageChannelId) await sendConfiguredLog(message.guild, config.messageChannelId, "🗑️ ลบข้อความ\nสมาชิก: " + message.author.tag + "\nห้อง: #" + (message.channel?.name || "unknown") + "\nข้อความ: " + String(message.content || "(ไม่มีเนื้อหาใน cache)").slice(0, 900));
});
client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
  if (!newMessage.guild || !newMessage.author || newMessage.author.bot || oldMessage.content === newMessage.content) return;
  recordAdminAuditEvent(newMessage.guild.id, { type: "chat", action: "แก้ไขข้อความ", memberId: newMessage.author.id, memberTag: newMessage.author.tag, channelId: newMessage.channel?.id || "", channelName: newMessage.channel?.name || "", details: "ก่อน: " + String(oldMessage.content || "").slice(0, 200) + " • หลัง: " + String(newMessage.content || "").slice(0, 200) });
  const config = readDashboardSettingsSafe().adminLogs?.[newMessage.guild.id];
  if (config?.enabled && config.messageChannelId) await sendConfiguredLog(newMessage.guild, config.messageChannelId, "✏️ แก้ไขข้อความ\nสมาชิก: " + newMessage.author.tag + "\nห้อง: #" + (newMessage.channel?.name || "unknown") + "\nก่อน: " + String(oldMessage.content || "").slice(0, 450) + "\nหลัง: " + String(newMessage.content || "").slice(0, 450));
});
client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const guild = newState.guild || oldState.guild;
  if (!guild) return;
  const config = readDashboardSettingsSafe().adminLogs?.[guild.id];
  if (!config?.enabled || !config.voiceChannelId) return;
  const member = newState.member || oldState.member;
  if (!member || member.user.bot) return;
  const lines = [];
  if (oldState.channelId !== newState.channelId) {
    const action = !oldState.channelId ? "เข้าร่วมห้องเสียง" : !newState.channelId ? "ออกจากห้องเสียง" : "ย้ายห้องเสียง";
    lines.push("🔊 " + action, "จาก: " + (oldState.channel?.name || "—"), "ไป: " + (newState.channel?.name || "—"));
  }
  if (oldState.serverMute !== newState.serverMute) lines.push(newState.serverMute ? "🎙️ แอดมินปิดไมค์สมาชิก (Server Mute)" : "🎙️ แอดมินเปิดไมค์สมาชิก (Server Unmute)");
  if (oldState.serverDeaf !== newState.serverDeaf) lines.push(newState.serverDeaf ? "🔇 แอดมินปิดเสียงหูฟังสมาชิก (Server Deaf)" : "🔊 แอดมินเปิดเสียงหูฟังสมาชิก (Server Undeaf)");
  if (oldState.selfMute !== newState.selfMute) lines.push(newState.selfMute ? "สมาชิกปิดไมค์ตัวเอง" : "สมาชิกเปิดไมค์ตัวเอง");
  if (oldState.selfDeaf !== newState.selfDeaf) lines.push(newState.selfDeaf ? "สมาชิกปิดเสียงหูฟังตัวเอง" : "สมาชิกเปิดเสียงหูฟังตัวเอง");
  // Admin-controlled voice actions are reported as image cards by GuildAuditLogEntryCreate.
});

client.on(Events.MessageCreate, async (message) => {
  try {
    await handleOnKingSecurity(message).catch(error => console.error("ON KING SECURITY error:", error.message));
    await arthurAI.handleMessage(message);
  } catch (error) {
    console.error("ARTHUR message handler error:", error);
  }
});

client.on(Events.Error, (error) => {
  console.error("Discord client error:", error);
});

process.on("unhandledRejection", (error) => {
  console.error("Unhandled promise rejection:", error);
});


client.on(Events.GuildMemberAdd, async member => {
  if (!member.guild || member.user.bot) return;
  recordAdminAuditEvent(member.guild.id, {
    type: "member", action: "สมาชิกเข้าร่วมเซิร์ฟเวอร์",
    memberId: member.id, memberTag: member.user.tag,
    details: "เข้าร่วม ON KING COMMUNITY"
  });
  const config = readDashboardSettingsSafe().adminLogs?.[member.guild.id];
  if (config?.enabled && config.messageChannelId) {
    await sendConfiguredLog(member.guild, config.messageChannelId,
      "🟢 สมาชิกเข้าร่วมเซิร์ฟเวอร์\nสมาชิก: " + member.user.tag + "\nID: " + member.id);
  }
});
client.on(Events.GuildMemberRemove, async member => {
  if (!member.guild || member.user?.bot) return;
  recordAdminAuditEvent(member.guild.id, {
    type: "member", action: "สมาชิกออกจากเซิร์ฟเวอร์",
    memberId: member.id, memberTag: member.user?.tag || member.id,
    details: "ออกจาก ON KING COMMUNITY"
  });
  const config = readDashboardSettingsSafe().adminLogs?.[member.guild.id];
  if (config?.enabled && config.messageChannelId) {
    await sendConfiguredLog(member.guild, config.messageChannelId,
      "🔴 สมาชิกออกจากเซิร์ฟเวอร์\nสมาชิก: " + (member.user?.tag || member.id) + "\nID: " + member.id);
  }
});
client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
  if (!newMember.guild || newMember.user.bot) return;
  const changes = [];
  if (oldMember.nickname !== newMember.nickname) changes.push("ชื่อเล่น: " + (oldMember.nickname || "ไม่มี") + " → " + (newMember.nickname || "ไม่มี"));
  const before = new Set(oldMember.roles.cache.keys());
  const after = new Set(newMember.roles.cache.keys());
  const added = [...after].filter(id => !before.has(id)).map(id => newMember.guild.roles.cache.get(id)?.name || id);
  const removed = [...before].filter(id => !after.has(id)).map(id => oldMember.guild.roles.cache.get(id)?.name || id);
  if (added.length) changes.push("เพิ่มยศ: " + added.join(", "));
  if (removed.length) changes.push("ถอดยศ: " + removed.join(", "));
  if (!changes.length) return;
  recordAdminAuditEvent(newMember.guild.id, {
    type: "member", action: "เปลี่ยนข้อมูลสมาชิก / ยศ",
    memberId: newMember.id, memberTag: newMember.user.tag,
    details: changes.join(" • ")
  });
  // Detailed admin attribution and image reporting are handled by GuildAuditLogEntryCreate.
});
client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const guild = newState.guild || oldState.guild;
  const member = newState.member || oldState.member;
  if (!guild || !member || member.user?.bot) return;
  const config = readDashboardSettingsSafe().adminLogs?.[guild.id];
  const channelId = config?.voiceChannelId || config?.messageChannelId;
  const events = [];
  const channelChanged = oldState.channelId !== newState.channelId;

  if (channelChanged) {
    events.push({
      action: !oldState.channelId ? "สมาชิกเข้าร่วมห้องเสียง" : !newState.channelId ? "สมาชิกออกจากห้องเสียง" : "สมาชิกย้ายห้องเสียงด้วยตัวเอง",
      details: "จากห้อง: " + (oldState.channel?.name || "—") + " • ไปยังห้อง: " + (newState.channel?.name || "—"),
      auditTypes: !newState.channelId ? [27] : oldState.channelId ? [26] : [], auditKeys: []
    });
  }
  if (oldState.selfMute !== newState.selfMute) {
    events.push({ action: newState.selfMute ? "สมาชิกปิดไมค์ตัวเอง" : "สมาชิกเปิดไมค์ตัวเอง", details: "สถานะไมค์ส่วนตัว: " + (newState.selfMute ? "ปิด" : "เปิด") });
  }
  if (oldState.selfDeaf !== newState.selfDeaf) {
    events.push({ action: newState.selfDeaf ? "สมาชิกปิดเสียงหูฟังตัวเอง" : "สมาชิกเปิดเสียงหูฟังตัวเอง", details: "สถานะหูฟังส่วนตัว: " + (newState.selfDeaf ? "ปิด" : "เปิด") });
  }
  if (oldState.serverMute !== newState.serverMute) {
    events.push({ action: newState.serverMute ? "แอดมินปิดไมค์สมาชิก" : "แอดมินเปิดไมค์สมาชิก", details: "สถานะไมค์เซิร์ฟเวอร์: " + (newState.serverMute ? "ปิด" : "เปิด"), auditTypes: [24], auditKeys: ["mute"] });
  }
  if (oldState.serverDeaf !== newState.serverDeaf) {
    events.push({ action: newState.serverDeaf ? "แอดมินปิดเสียงหูฟังสมาชิก" : "แอดมินเปิดเสียงหูฟังสมาชิก", details: "สถานะหูฟังเซิร์ฟเวอร์: " + (newState.serverDeaf ? "ปิด" : "เปิด"), auditTypes: [24], auditKeys: ["deaf"] });
  }

  for (const event of events) {
    recordAdminAuditEvent(guild.id, {
      type: "voice", action: event.action, memberId: member.id,
      memberTag: member.user.tag, details: event.details,
      fromChannelId: oldState.channelId || "", fromChannelName: oldState.channel?.name || "",
      toChannelId: newState.channelId || "", toChannelName: newState.channel?.name || "",
      channelId: newState.channelId || oldState.channelId || "",
      channelName: newState.channel?.name || oldState.channel?.name || ""
    });
    if (!config?.enabled || !channelId) continue;

    // Admin-controlled voice changes are sent by GuildAuditLogEntryCreate to avoid duplicate cards.
    if (event.auditTypes?.length) {
      setTimeout(async () => {
        try {
          let adminEntry = null;
          for (const type of event.auditTypes) {
            const audit = await guild.fetchAuditLogs({ type, limit: 8 });
            adminEntry = audit.entries.find(item =>
              String(item.target?.id || "") === String(member.id) &&
              Date.now() - Number(item.createdTimestamp || 0) < 5000 &&
              (!event.auditKeys?.length || (item.changes || []).some(change => event.auditKeys.includes(change.key)))
            );
            if (adminEntry) break;
          }
          if (adminEntry?.executor) return;
          await sendAdminActivityCard(guild, channelId, {
            executorId: member.id, executorName: member.displayName,
            targetId: member.id, targetName: member.displayName,
            action: event.action, details: event.details,
            time: new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "medium" })
          });
        } catch (error) {
          console.warn("[ADMIN AUDIT] Voice card fallback failed:", error.message);
        }
      }, 1600);
      continue;
    }

    await sendAdminActivityCard(guild, channelId, {
      executorId: member.id, executorName: member.displayName,
      targetId: member.id, targetName: member.displayName,
      action: event.action, details: event.details,
      time: new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "medium" })
    });
  }
});
client.on(Events.GuildAuditLogEntryCreate, async (entry, guild) => {
  try {
    if (!guild || !entry.executor || entry.executor.bot) return;
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    const changeNames = changes.map(change => change.key);
    let action = ({
      1: "แก้ไขเซิร์ฟเวอร์", 10: "สร้างห้อง", 11: "แก้ไขห้อง", 12: "ลบห้อง",
      13: "สร้างสิทธิ์ห้อง", 14: "แก้ไขสิทธิ์ห้อง", 15: "ลบสิทธิ์ห้อง",
      20: "เตะสมาชิก", 21: "ล้างสมาชิกที่ไม่ใช้งาน", 22: "แบนสมาชิก", 23: "ปลดแบนสมาชิก",
      24: "แก้ไขข้อมูลสมาชิก", 25: "เพิ่มหรือถอดยศสมาชิก", 26: "ย้ายสมาชิกห้องเสียง",
      27: "นำสมาชิกออกจากห้องเสียง", 28: "เพิ่มบอท",
      30: "สร้างยศ", 31: "แก้ไขยศ", 32: "ลบยศ",
      40: "สร้างคำเชิญ", 41: "แก้ไขคำเชิญ", 42: "ลบคำเชิญ",
      50: "สร้าง Webhook", 51: "แก้ไข Webhook", 52: "ลบ Webhook",
      60: "สร้างอีโมจิ", 61: "แก้ไขอีโมจิ", 62: "ลบอีโมจิ",
      72: "ลบข้อความ", 73: "ลบข้อความจำนวนมาก", 74: "ปักหมุดข้อความ", 75: "ยกเลิกปักหมุดข้อความ",
      80: "เชื่อมต่อ Integration", 81: "แก้ไข Integration", 82: "ลบ Integration",
      83: "สร้าง Stage", 84: "แก้ไข Stage", 85: "ลบ Stage",
      90: "สร้างสติกเกอร์", 91: "แก้ไขสติกเกอร์", 92: "ลบสติกเกอร์",
      100: "สร้างกิจกรรม", 101: "แก้ไขกิจกรรม", 102: "ลบกิจกรรม",
      110: "สร้างเธรด", 111: "แก้ไขเธรด", 112: "ลบเธรด",
      140: "สร้างเสียง", 141: "แก้ไขเสียง", 142: "ลบเสียง"
    })[entry.action] || ("กิจกรรมแอดมิน #" + entry.action);
    if (changeNames.includes("mute")) action = changes.find(change => change.key === "mute")?.new ? "แอดมินปิดไมค์สมาชิก" : "แอดมินเปิดไมค์สมาชิก";
    if (changeNames.includes("deaf")) action = changes.find(change => change.key === "deaf")?.new ? "แอดมินปิดเสียงหูฟังสมาชิก" : "แอดมินเปิดเสียงหูฟังสมาชิก";
    const details = changes.map(change => change.key + ": " + JSON.stringify(change.new ?? change.old ?? null)).join(" • ");
    const targetTag = entry.target?.tag || entry.target?.username || entry.target?.name || "รายการที่เกี่ยวข้อง";
    const executorTag = entry.executor.tag || entry.executor.username || entry.executor.id;
    recordAdminAuditEvent(guild.id, {
      type: "admin", action: "แอดมิน: " + action,
      memberId: entry.target?.id || "", memberTag: targetTag,
      executorId: entry.executor.id, executorTag,
      details: (entry.target?.id ? "เป้าหมาย Discord ID: " + entry.target.id + " • " : "") + details,
      reason: entry.reason || ""
    });
    const config = readDashboardSettingsSafe().adminLogs?.[guild.id];
    if (config?.enabled && (config.messageChannelId || config.voiceChannelId)) {
      const targetName = entry.target?.displayName || entry.target?.name || entry.target?.tag ||
        (entry.target?.id ? (entry.target?.username || "สมาชิก/รายการที่เกี่ยวข้อง") : "ไม่ระบุ");
      const readableDetails = changes.map(change => {
        const keyNames = {
          nick: "ชื่อเล่น", roles: "ยศ", mute: "ปิดไมค์เซิร์ฟเวอร์",
          deaf: "ปิดเสียงหูฟังเซิร์ฟเวอร์", communication_disabled_until: "หมดเวลาจำกัดการสื่อสาร",
          channel_id: "ห้องเสียง", name: "ชื่อ", topic: "หัวข้อ", permissions: "สิทธิ์",
          allow: "อนุญาต", deny: "ปฏิเสธ", color: "สี", hoist: "แสดงแยกกลุ่ม",
          mentionable: "กล่าวถึงได้", bitrate: "คุณภาพเสียง", user_limit: "จำกัดจำนวนคน"
        };
        const formatValue = value => {
          const resolveId = id => guild.roles.cache.get(id)?.name || guild.channels.cache.get(id)?.name || "มีการเปลี่ยนแปลง";
          if (typeof value === "string" && /^\d{16,22}$/.test(value)) return resolveId(value);
          if (Array.isArray(value)) return value.map(item => {
            const id = typeof item === "string" ? item : item?.id;
            return (id && resolveId(id)) || item?.name || String(item);
          }).join(", ");
          if (value && typeof value === "object") return value.name || (value.id ? resolveId(value.id) : "มีการเปลี่ยนแปลง");
          if (typeof value === "boolean") return value ? "เปิด" : "ปิด";
          return value == null ? "—" : String(value);
        };
        return (keyNames[change.key] || change.key) + ": " +
          formatValue(change.old) + " → " + formatValue(change.new);
      }).join(" • ");
      const isMemberTarget = entry.target?.id && (entry.target?.tag || entry.target?.username || (entry.action >= 20 && entry.action <= 27));
      const isVoiceAudit = [24, 26, 27].includes(Number(entry.action));
      const auditChannelId = isVoiceAudit ? (config.voiceChannelId || config.messageChannelId) : (config.messageChannelId || config.voiceChannelId);
      await sendAdminActivityCard(guild, auditChannelId, {
        executorId: entry.executor?.id,
        executorName: executorTag,
        targetId: isMemberTarget ? entry.target.id : "",
        targetName,
        action,
        details: (readableDetails || "ไม่มีรายละเอียดเพิ่มเติม").slice(0, 500),
        reason: entry.reason || "",
        time: new Date(entry.createdTimestamp || Date.now()).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "medium" })
      });
    }  } catch (error) { console.error("[ADMIN AUDIT] Audit-log event failed:", error.message); }
});

startDashboardApi(client);

client.login(token).catch((error) => {
  console.error("เข้าสู่ระบบ Discord ไม่สำเร็จ:", error.message);
  process.exit(1);
});
