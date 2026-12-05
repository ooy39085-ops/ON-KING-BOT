const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ChannelType, PermissionFlagsBits
} = require("discord.js");
const { DisTube, RepeatMode } = require("distube");
const { YouTubePlugin } = require("@distube/youtube");
const { SpotifyPlugin } = require("@distube/spotify");
const fs = require("node:fs");
const path = require("node:path");

const DATA_FILE = path.join(__dirname, "onking-music-data.json");
let musicData = { favorites: {}, stats: {}, settings: {} };
try {
  if (fs.existsSync(DATA_FILE)) musicData = { ...musicData, ...JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) };
} catch (error) { console.error("ON KING MUSIC data load:", error.message); }
musicData.favorites ||= {};
musicData.stats ||= {};
musicData.settings ||= {};

function saveMusicData() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(musicData, null, 2)); }
  catch (error) { console.error("ON KING MUSIC data save:", error.message); }
}
function favoriteList(guildId, userId) {
  musicData.favorites[guildId] ||= {};
  musicData.favorites[guildId][userId] ||= [];
  return musicData.favorites[guildId][userId];
}
function getState(guildId) {
  musicData.settings[guildId] ||= {};
  if (!Number.isFinite(musicData.settings[guildId].volume)) musicData.settings[guildId].volume = 70;
  return musicData.settings[guildId];
}
function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "LIVE";
  const n = Math.floor(seconds);
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}

const textChannels = new Map();
const controlMessages = new Map();
const progressTimers = new Map();
const requestChains = new Map();
const switchingGuilds = new Set();
const finishingGuilds = new Set();
let distube = null;
let initialized = false;

const commands = [
  new SlashCommandBuilder().setName("play").setDescription("ค้นหาและเล่นเพลงจาก YouTube / Spotify").addStringOption(o => o.setName("query").setDescription("ชื่อเพลงหรือลิงก์ YouTube / Spotify").setRequired(true)),
  new SlashCommandBuilder().setName("pause").setDescription("พักเพลง"),
  new SlashCommandBuilder().setName("resume").setDescription("เล่นเพลงต่อ"),
  new SlashCommandBuilder().setName("skip").setDescription("ข้ามเพลง"),
  new SlashCommandBuilder().setName("queue").setDescription("ดูคิวเพลง"),
  new SlashCommandBuilder().setName("volume").setDescription("ปรับเสียง").addIntegerOption(o => o.setName("level").setDescription("ระดับเสียง 0 ถึง 100").setMinValue(0).setMaxValue(100).setRequired(true)),
  new SlashCommandBuilder().setName("stopmusic").setDescription("หยุดเพลงและกลับห้องเสียงประจำ"),
  new SlashCommandBuilder().setName("music").setDescription("เปิดเมนู ON KING MUSIC"),
  new SlashCommandBuilder().setName("music-setup").setDescription("ตั้งค่าห้องฝากเพลงและห้องเสียงสำหรับ ON KING MUSIC")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption(o => o.setName("request_channel").setDescription("ห้องข้อความสำหรับฝากเพลง").addChannelTypes(ChannelType.GuildText).setRequired(true))
    .addChannelOption(o => o.setName("voice_channel").setDescription("ห้องเสียงประจำของระบบเพลง").addChannelTypes(ChannelType.GuildVoice).setRequired(true))
].map(x => x.toJSON());

function currentSong(queue) {
  return queue?.songs?.[0] || null;
}
function controlButtons(queue) {
  const paused = Boolean(queue?.paused);
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("okm:toggle").setEmoji(paused ? "▶️" : "⏸️").setLabel(paused ? "เล่นต่อ" : "พักเพลง").setStyle(paused ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("okm:skip").setEmoji("⏭️").setLabel("เพลงถัดไป").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("okm:vol_down").setEmoji("🔉").setLabel("ลดเสียง").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("okm:vol_up").setEmoji("🔊").setLabel("เพิ่มเสียง").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("okm:queue").setEmoji("📜").setLabel("ดูคิว").setStyle(ButtonStyle.Primary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("okm:stop").setEmoji("⏹️").setLabel("หยุดเพลง").setStyle(ButtonStyle.Danger)
    )
  ];
}

function nowPlayingEmbed(song, queue, guildId) {
  song = song || {};
  const state = getState(guildId);
  const duration = Number(song.duration || 0);
  const position = Number(queue?.currentTime || 0);
  const progress = duration > 0 ? Math.max(0, Math.min(12, Math.round((position / duration) * 12))) : 0;
  const bar = duration > 0 ? "▬".repeat(progress) + "🔘" + "▬".repeat(12 - progress) : "🔴 LIVE";
  const embed = new EmbedBuilder().setColor(0xD4AF37).setTitle("👑 ON KING MUSIC • NOW PLAYING")
    .setDescription("**[" + (song.name || "ไม่ทราบชื่อเพลง") + "](" + (song.url || "https://discord.com") + ")**\nศิลปิน: " + (song.uploader?.name || "ไม่ระบุ"))
    .addFields(
      { name: "ความคืบหน้า", value: bar + "\n" + formatTime(position) + " / " + formatTime(duration), inline: false },
      { name: "เสียง", value: (queue?.volume ?? state.volume) + "%", inline: true },
      { name: "แหล่งเพลง", value: song.source || "YouTube / Spotify", inline: true }
    ).setFooter({ text: "ON KING COMMUNITY • MUSIC" });
  if (song.thumbnail) embed.setThumbnail(song.thumbnail);
  return embed;
}

function queueEmbed(queue, guildId) {
  const songs = queue?.songs || [];
  const current = songs[0];
  const lines = songs.slice(1, 16).map((song, index) => (index + 1) + ". " + (song.name || "ไม่ทราบชื่อเพลง"));
  return new EmbedBuilder().setColor(0xD4AF37).setTitle("👑 ON KING MUSIC • QUEUE")
    .setDescription("สถานะ: " + (queue?.paused ? "พักเพลง" : queue?.playing ? "กำลังเล่น" : "ไม่มีคิว") +
      "\nกำลังเล่น: " + (current?.name || "ไม่มี") + "\n\n" +
      (lines.join("\n") || "ไม่มีเพลงถัดไป") +
      (songs.length > 16 ? "\nและอีก " + (songs.length - 16) + " เพลง" : ""))
    .addFields({ name: "เสียง", value: (queue?.volume ?? getState(guildId).volume) + "%", inline: true });
}

function musicMenuRows() {
  const menu = new StringSelectMenuBuilder().setCustomId("okm:menu").setPlaceholder("เลือกเมนูเพลง")
    .addOptions(
      { label: "ดูเนื้อเพลง", value: "lyrics", emoji: "🎤" },
      { label: "สุ่มคิวเพลง", value: "shuffle", emoji: "🔀" },
      { label: "เล่นซ้ำเพลงนี้", value: "repeat_track", emoji: "🔂" },
      { label: "เล่นซ้ำทั้งคิว", value: "repeat_queue", emoji: "🔁" },
      { label: "ปิดเล่นซ้ำ", value: "repeat_off", emoji: "➡️" },
      { label: "บันทึกเพลงโปรด", value: "favorite_save", emoji: "💛" },
      { label: "ดูเพลงโปรด", value: "favorite_list", emoji: "📚" },
      { label: "เปิดเพลงโปรด", value: "favorite_play", emoji: "▶️" },
      { label: "เพลงยอดนิยม", value: "stats", emoji: "🏆" }
    );
  return [new ActionRowBuilder().addComponents(menu)];
}

async function lookupLyrics(song) {
  const title = String(song?.name || "").replace(/\s*\([^)]*\)/g, "").trim();
  const artist = String(song?.uploader?.name || "").split(/[,-]/)[0].trim();
  const params = new URLSearchParams({ track_name: title, artist_name: artist });
  const response = await fetch("https://lrclib.net/api/search?" + params, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("บริการเนื้อเพลงไม่พร้อมใช้งาน");
  const results = await response.json();
  return Array.isArray(results) ? results.find(x => x.plainLyrics || x.syncedLyrics) || null : null;
}

async function setVoiceChannelSongStatus(client, channelId, title) {
  if (!channelId) return;
  try {
    await client.rest.put("/channels/" + channelId + "/voice-status", {
      body: { status: title ? ("🎵 " + String(title)).slice(0, 500) : null }
    });
  } catch (error) { console.warn("ON KING MUSIC voice status:", error?.message || error); }
}

async function publishNowPlaying(queue, song) {
  const guildId = queue?.id || queue?.guild?.id;
  const channel = textChannels.get(guildId);
  if (!channel) return;
  const payload = { embeds: [nowPlayingEmbed(song, queue, guildId)], components: controlButtons(queue) };
  const previous = controlMessages.get(guildId);
  try {
    const latest = await channel.send(payload);
    controlMessages.set(guildId, latest);
    if (previous) await previous.delete().catch(() => {});
  } catch (error) { console.error("ON KING MUSIC panel publish:", error.message); }
}

function startProgressUpdates(guildId) {
  if (progressTimers.has(guildId)) clearInterval(progressTimers.get(guildId));
  let updating = false;
  const timer = setInterval(async () => {
    const queue = distube?.getQueue(guildId);
    const message = controlMessages.get(guildId);
    const song = currentSong(queue);
    if (!song || !message || updating) return;
    updating = true;
    try {
      await message.edit({ embeds: [nowPlayingEmbed(song, queue, guildId)], components: controlButtons(queue) });
    } catch (error) { console.warn("ON KING MUSIC progress update:", error?.message || error); }
    finally { updating = false; }
  }, 10000);
  if (timer.unref) timer.unref();
  progressTimers.set(guildId, timer);
}

async function closeControlMessage(guildId, content) {
  const message = controlMessages.get(guildId);
  if (message) {
    await message.edit({ content: content || "⏹️ เพลงจบแล้วครับ", embeds: [], components: [] }).catch(() => {});
    controlMessages.delete(guildId);
  }
  if (progressTimers.has(guildId)) clearInterval(progressTimers.get(guildId));
  progressTimers.delete(guildId);
}

async function finish(guildId, client, sendNotice = true) {
  finishingGuilds.add(guildId);
  const queue = distube?.getQueue(guildId);
  const channelId = queue?.voiceChannel?.id || queue?.voiceChannelId;
  if (queue) await queue.stop().catch(error => console.warn("ON KING MUSIC stop:", error.message));
  await closeControlMessage(guildId, "⏹️ หยุดเพลงแล้วครับ ON KING กลับห้องเสียงประจำให้แล้ว 👑");
  if (channelId) await setVoiceChannelSongStatus(client, channelId, null);
  textChannels.delete(guildId);
  await require("./voice-presence").clearTemporaryVoiceChannel(client, guildId)
    .catch(error => console.error("ON KING MUSIC restore voice:", error));
  finishingGuilds.delete(guildId);
  if (sendNotice) console.log("ON KING MUSIC: stopped and restored permanent voice for", guildId);
}

async function initialize(client) {
  if (initialized) return true;
  distube = new DisTube(client, {
    plugins: [new SpotifyPlugin(), new YouTubePlugin()],
    emitNewSongOnly: false,
    savePreviousSongs: true,
    joinNewVoiceChannel: true,
    leaveOnEmpty: false,
    leaveOnFinish: false,
    ffmpeg: { path: require("ffmpeg-static") }
  });

  distube.on("playSong", async (queue, song) => {
    const guildId = queue.id || queue.guild?.id;
    const key = song.url || song.name;
    musicData.stats[guildId] ||= {};
    const stat = musicData.stats[guildId][key] || { title: song.name || "ไม่ทราบชื่อเพลง", plays: 0 };
    stat.title = song.name || stat.title;
    stat.plays += 1;
    stat.lastPlayedAt = new Date().toISOString();
    musicData.stats[guildId][key] = stat;
    saveMusicData();
    const channelId = queue.voiceChannel?.id || queue.voiceChannelId;
    if (channelId) await setVoiceChannelSongStatus(client, channelId, song.name);
    await publishNowPlaying(queue, song);
    startProgressUpdates(guildId);
  });
  distube.on("finish", async queue => {
    const guildId = queue.id || queue.guild?.id;
    const channel = textChannels.get(guildId);
    if (channel) await channel.send("คิวเพลงหมดแล้วครับ ON KING กำลังกลับห้องเสียงประจำให้แล้ว 👑").catch(() => {});
  });
  distube.on("deleteQueue", async queue => {
    const guildId = queue.id || queue.guild?.id;
    const channelId = queue.voiceChannel?.id || queue.voiceChannelId;
    if (channelId) await setVoiceChannelSongStatus(client, channelId, null);
    await closeControlMessage(guildId, "คิวเพลงหมดแล้วครับ 👑");
    if (!switchingGuilds.has(guildId) && !finishingGuilds.has(guildId)) {
      textChannels.delete(guildId);
      await require("./voice-presence").clearTemporaryVoiceChannel(client, guildId).catch(() => {});
    }
  });
  distube.on("error", (channel, error) => {
    console.error("ON KING MUSIC playback error:", error?.message || error);
    if (channel?.send) channel.send("เพลงนี้เล่นไม่ได้ครับ กรุณาลองค้นหาชื่อเพลงหรือใช้ลิงก์อื่นครับ").catch(() => {});
  });
  initialized = true;
  console.log("ON KING MUSIC: Node.js DisTube engine initialized (YouTube + Spotify, FFmpeg local)");
  return true;
}

function sendRawData() { return false; }

async function playRequest(guild, member, voiceChannel, query, textChannel, client) {
  if (!query) throw new Error("กรุณาระบุชื่อเพลงหรือลิงก์เพลงครับ");
  const me = await guild.members.fetchMe();
  if (!voiceChannel.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak"])) {
    throw new Error("บอทต้องมีสิทธิ์ View Channel, Connect และ Speak ในห้องเสียงครับ");
  }

  const existing = distube.getQueue(guild.id);
  const moving = Boolean(existing?.voiceChannel?.id && existing.voiceChannel.id !== voiceChannel.id);
  if (moving) {
    switchingGuilds.add(guild.id);
    const oldChannelId = existing.voiceChannel.id;
    await setVoiceChannelSongStatus(client, oldChannelId, null);
    await existing.stop();
    await require("./voice-presence").setTemporaryVoiceChannel(client, guild.id, voiceChannel.id);
    switchingGuilds.delete(guild.id);
  } else {
    await require("./voice-presence").setTemporaryVoiceChannel(client, guild.id, voiceChannel.id);
  }

  textChannels.set(guild.id, textChannel);
  try {
    const beforeCount = moving ? 0 : (existing?.songs?.length || 0);
    const queue = await distube.play(voiceChannel, query, { member, textChannel });
    if (!queue || queue === true) throw new Error("ระบบเพลงสร้างคิวไม่สำเร็จ กรุณาลองใหม่อีกครั้งครับ");
    const state = getState(guild.id);
    if (queue && queue.volume !== state.volume) await queue.setVolume(state.volume);
    const songs = queue?.songs || [];
    // Keep the existing safety cap: one current track plus at most 99 waiting.
    if (songs.length > 100) songs.splice(100);
    const added = Math.max(1, Math.min(100, songs.length - beforeCount));
    const embed = new EmbedBuilder().setColor(0xD4AF37)
      .setTitle(moving ? "🎵 เปลี่ยนห้องและเริ่มเพลงล่าสุดแล้ว" : "🎵 เพิ่มเพลงเข้าคิวแล้ว")
      .setDescription("**" + (songs[0]?.name || query) + "**")
      .addFields(
        { name: "ผู้ฝากเพลง", value: member.toString(), inline: true },
        { name: "สถานะห้องเสียง", value: moving ? "หยุดเพลงเดิม ล้างคิวเดิม และย้ายตามผู้ฝากล่าสุดแล้วครับ 👑" : "เพิ่มรายการเข้าคิวเรียบร้อยครับ", inline: false }
      );
    await textChannel.send({ embeds: [embed], allowedMentions: { repliedUser: false } }).catch(() => {});
    return added;
  } catch (error) {
    console.error("ON KING MUSIC play request:", error);
    throw error;
  }
}

async function handleCommand(i, client) {
  if (!i.guild) {
    await i.reply({ content: "ใช้ระบบเพลงในเซิร์ฟเวอร์เท่านั้นครับ", ephemeral: true });
    return true;
  }
  const guild = i.guild;
  const name = i.commandName;

  if (name === "music-setup") {
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await i.reply({ content: "คำสั่งนี้สำหรับแอดมินที่มีสิทธิ์ Manage Server เท่านั้นครับ", ephemeral: true });
      return true;
    }
    const requestChannel = i.options.getChannel("request_channel", true);
    const voiceChannel = i.options.getChannel("voice_channel", true);
    const me = await guild.members.fetchMe();
    if (!requestChannel.permissionsFor(me)?.has(["ViewChannel", "SendMessages", "EmbedLinks"])) {
      await i.reply({ content: "บอทต้องมีสิทธิ์ View Channel, Send Messages และ Embed Links ในห้องฝากเพลงครับ", ephemeral: true });
      return true;
    }
    if (!voiceChannel.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak"])) {
      await i.reply({ content: "บอทต้องมีสิทธิ์ View Channel, Connect และ Speak ในห้องเสียงครับ", ephemeral: true });
      return true;
    }
    musicData.settings[guild.id] = { ...getState(guild.id), requestChannelId: requestChannel.id, voiceChannelId: voiceChannel.id };
    saveMusicData();
    await i.reply({
      content: "ตั้งค่าห้องฝากเพลง ON KING สำเร็จแล้วครับ 👑\nห้องฝากเพลง: " + requestChannel + "\nห้องเสียงประจำ: " + voiceChannel + "\nสมาชิกพิมพ์ชื่อเพลงหรือลิงก์ในห้องฝากเพลงได้เลยครับ",
      ephemeral: true
    });
    return true;
  }

  if (name === "music") {
    await i.reply({ content: "👑 **ON KING MUSIC • เมนูพิเศษ**\nเลือกเมนูที่ต้องการได้เลยครับ", components: musicMenuRows(), ephemeral: true });
    return true;
  }

  if (name === "play") {
    const member = await guild.members.fetch(i.user.id).catch(() => null);
    const voice = member?.voice?.channel;
    if (!voice || !voice.isVoiceBased()) {
      await i.reply({ content: "กรุณาเข้าห้องเสียงก่อนใช้ /play ครับ", ephemeral: true });
      return true;
    }
    await i.deferReply();
    try {
      const added = await playRequest(guild, member, voice, i.options.getString("query", true).trim(), i.channel, client);
      await i.editReply("เพิ่มเพลง " + added + " รายการเข้าคิวแล้วครับ 👑");
    } catch (error) {
      await i.editReply("เล่นเพลงไม่สำเร็จ: " + String(error.message || error).slice(0, 500)).catch(() => {});
    }
    return true;
  }

  const queue = distube.getQueue(guild.id);
  const state = getState(guild.id);
  if (name === "pause") {
    if (queue?.playing) { await queue.pause(); await i.reply("พักเพลงแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงกำลังเล่นครับ", ephemeral: true });
    return true;
  }
  if (name === "resume") {
    if (queue?.paused) { await queue.resume(); await i.reply("เล่นเพลงต่อแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงให้เล่นต่อครับ", ephemeral: true });
    return true;
  }
  if (name === "skip") {
    if (queue?.playing) { await queue.skip(); await i.reply("ข้ามเพลงแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงให้ข้ามครับ", ephemeral: true });
    return true;
  }
  if (name === "queue") {
    await i.reply({ embeds: [queueEmbed(queue, guild.id)], ephemeral: true });
    return true;
  }
  if (name === "volume") {
    state.volume = i.options.getInteger("level", true);
    if (queue) await queue.setVolume(state.volume);
    saveMusicData();
    await i.reply("ปรับเสียงเป็น " + state.volume + "% แล้วครับ");
    return true;
  }
  if (name === "stopmusic") {
    await finish(guild.id, client, true);
    await i.reply("หยุดเพลงและกลับห้องเสียงประจำแล้วครับ 👑");
    return true;
  }
  return false;
}

async function handleInteraction(i, client) {
  if (i.isChatInputCommand() && commands.some(c => c.name === i.commandName)) return handleCommand(i, client);

  if (i.isStringSelectMenu() && i.customId === "okm:menu") {
    const action = i.values[0];
    const queue = distube?.getQueue(i.guildId);
    const song = currentSong(queue);
    if (action === "favorite_list") {
      const list = favoriteList(i.guildId, i.user.id);
      const description = list.length ? list.slice(0, 20).map((x, n) => (n + 1) + ". **" + x.title + "**").join("\n") : "ยังไม่มีเพลงโปรดครับ";
      await i.reply({ content: "💛 **เพลงโปรดของคุณ**\n" + description, ephemeral: true });
      return true;
    }
    if (action === "favorite_play") {
      const saved = favoriteList(i.guildId, i.user.id);
      if (!saved.length) return i.reply({ content: "คุณยังไม่มีเพลงโปรดให้เปิดครับ", ephemeral: true });
      const member = await i.guild.members.fetch(i.user.id).catch(() => null);
      if (!member?.voice?.channel) return i.reply({ content: "กรุณาเข้าห้องเสียงก่อนเปิดเพลงโปรดครับ", ephemeral: true });
      await i.deferReply({ ephemeral: true });
      let added = 0;
      for (const savedTrack of saved.slice(0, 25)) {
        try {
          await distube.play(member.voice.channel, savedTrack.url || savedTrack.title, { member, textChannel: i.channel });
          added += 1;
        } catch (error) { console.warn("ON KING MUSIC favorite:", error.message); }
      }
      await i.editReply(added ? "▶️ เพิ่มเพลงโปรด " + added + " รายการเข้าคิวแล้วครับ" : "ไม่สามารถโหลดเพลงโปรดได้ครับ");
      return true;
    }
    if (action === "stats") {
      const list = Object.values(musicData.stats[i.guildId] || {}).sort((a, b) => b.plays - a.plays).slice(0, 10);
      const description = list.length ? list.map((x, n) => (n + 1) + ". **" + x.title + "** — " + x.plays + " ครั้ง").join("\n") : "ยังไม่มีสถิติครับ";
      await i.reply({ content: "🏆 **เพลงยอดนิยมของเซิร์ฟเวอร์**\n" + description, ephemeral: true });
      return true;
    }
    if (!queue || !song) {
      await i.reply({ content: "ตอนนี้ไม่มีเพลงกำลังเล่นครับ", ephemeral: true });
      return true;
    }
    const member = await i.guild.members.fetch(i.user.id).catch(() => null);
    const voiceId = queue.voiceChannel?.id || queue.voiceChannelId;
    if (!member?.voice?.channelId || member.voice.channelId !== voiceId) {
      await i.reply({ content: "กรุณาอยู่ในห้องเสียงเดียวกับบอทก่อนใช้เมนูนี้ครับ", ephemeral: true });
      return true;
    }
    if (action === "lyrics") {
      await i.deferReply({ ephemeral: true });
      try {
        const lyric = await lookupLyrics(song);
        if (!lyric) return i.editReply("ไม่พบเนื้อเพลงนี้ครับ");
        await i.editReply("🎤 **" + (lyric.trackName || song.name) + " — " + (lyric.artistName || "") + "**\n" + String(lyric.plainLyrics || lyric.syncedLyrics).slice(0, 3800));
      } catch (error) { await i.editReply("ค้นหาเนื้อเพลงไม่สำเร็จ: " + error.message); }
      return true;
    }
    if (action === "shuffle") {
      await queue.shuffle();
      await i.reply({ content: "🔀 สุ่มลำดับเพลงในคิวแล้วครับ", ephemeral: true });
      return true;
    }
    if (action.startsWith("repeat_")) {
      const mode = action === "repeat_track" ? RepeatMode.SONG : action === "repeat_queue" ? RepeatMode.QUEUE : RepeatMode.DISABLED;
      await queue.setRepeatMode(mode);
      await i.reply({ content: "ตั้งค่าเล่นซ้ำเรียบร้อยแล้วครับ 👑", ephemeral: true });
      return true;
    }
    if (action === "favorite_save") {
      const list = favoriteList(i.guildId, i.user.id);
      const key = song.url || song.name;
      if (!list.some(x => x.key === key)) {
        list.push({ key, title: song.name || "ไม่ทราบชื่อเพลง", url: song.url || null });
        saveMusicData();
      }
      await i.reply({ content: "💛 บันทึกเพลงนี้ไว้ในเพลงโปรดแล้วครับ", ephemeral: true });
      return true;
    }
  }

  if (!i.isButton() || !i.customId.startsWith("okm:")) return false;
  const queue = distube?.getQueue(i.guildId);
  if (!queue) {
    await i.reply({ content: "ไม่มีเพลงกำลังเล่นครับ", ephemeral: true });
    return true;
  }
  const member = await i.guild.members.fetch(i.user.id).catch(() => null);
  const voiceId = queue.voiceChannel?.id || queue.voiceChannelId;
  if (!member?.voice?.channelId || member.voice.channelId !== voiceId) {
    await i.reply({ content: "กรุณาอยู่ในห้องเสียงเดียวกับบอทก่อนใช้ปุ่มควบคุมเพลงครับ", ephemeral: true });
    return true;
  }
  const action = i.customId.slice(4);
  const state = getState(i.guildId);
  if (action === "toggle") {
    if (queue.paused) await queue.resume();
    else await queue.pause();
    await i.update({ components: controlButtons(queue) });
    return true;
  }
  if (action === "skip") {
    await i.deferUpdate();
    await queue.skip();
    return true;
  }
  if (action === "vol_down" || action === "vol_up") {
    state.volume = Math.max(0, Math.min(100, (queue.volume ?? state.volume) + (action === "vol_up" ? 10 : -10)));
    await queue.setVolume(state.volume);
    saveMusicData();
    await i.update({ embeds: [nowPlayingEmbed(currentSong(queue), queue, i.guildId)], components: controlButtons(queue) });
    return true;
  }
  if (action === "queue") {
    await i.reply({ embeds: [queueEmbed(queue, i.guildId)], ephemeral: true });
    return true;
  }
  if (action === "stop") {
    await i.deferUpdate();
    await finish(i.guildId, client, true);
    return true;
  }
  await i.reply({ content: "ไม่รู้จักคำสั่งควบคุมนี้ครับ", ephemeral: true });
  return true;
}

async function processMusicRequest(message, client) {
  if (!message?.guild || message.author?.bot) return false;
  const config = musicData.settings?.[message.guild.id];
  if (!config?.requestChannelId || message.channelId !== config.requestChannelId) return false;
  const query = String(message.content || "").trim();
  if (!query) return false;
  const member = await message.guild.members.fetch(message.author.id).catch(() => null);
  const voice = member?.voice?.channel;
  if (!voice || !voice.isVoiceBased()) {
    await message.reply("ก่อนฝากเพลง กรุณาเข้าห้องเสียงที่ต้องการฟังเพลงก่อนนะครับ 👑").catch(() => {});
    return true;
  }
  try {
    const added = await playRequest(message.guild, member, voice, query, message.channel, client);
    await message.reply("เพิ่มเพลง " + added + " รายการเข้าคิวแล้วครับ 👑").catch(() => {});
  } catch (error) {
    console.error("ON KING MUSIC request error:", error);
    await message.reply("เพิ่มเพลงไม่สำเร็จครับ: " + String(error.message || error).slice(0, 500)).catch(() => {});
  }
  return true;
}

async function handleMessage(message, client) {
  if (!message?.guild) return false;
  const guildId = message.guild.id;
  const previous = requestChains.get(guildId) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => processMusicRequest(message, client));
  requestChains.set(guildId, current);
  try { return await current; }
  finally { if (requestChains.get(guildId) === current) requestChains.delete(guildId); }
}

async function handleVoiceStateUpdate() {
  return false;
}

module.exports = { commands, initialize, sendRawData, handleInteraction, handleMessage, handleVoiceStateUpdate };
