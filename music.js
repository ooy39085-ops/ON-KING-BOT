const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { LavalinkManager } = require("lavalink-client");

const queues = new Map();
const textChannels = new Map();
let manager = null;
let initialized = false;
let initPromise = null;

const commands = [
  new SlashCommandBuilder().setName("play").setDescription("ค้นหาและเล่นเพลงจาก YouTube / Spotify").addStringOption(o => o.setName("query").setDescription("ชื่อเพลงหรือลิงก์ YouTube / Spotify").setRequired(true)),
  new SlashCommandBuilder().setName("pause").setDescription("พักเพลง"),
  new SlashCommandBuilder().setName("resume").setDescription("เล่นเพลงต่อ"),
  new SlashCommandBuilder().setName("skip").setDescription("ข้ามเพลง"),
  new SlashCommandBuilder().setName("queue").setDescription("ดูคิวเพลง"),
  new SlashCommandBuilder().setName("volume").setDescription("ปรับเสียง").addIntegerOption(o => o.setName("level").setDescription("ระดับเสียง 0 ถึง 100").setMinValue(0).setMaxValue(100).setRequired(true)),
  new SlashCommandBuilder().setName("stopmusic").setDescription("หยุดเพลงและกลับห้องเสียงประจำ")
].map(x => x.toJSON());

function nodeConfig() {
  const host = process.env.LAVALINK_HOST;
  const password = process.env.LAVALINK_PASSWORD;
  if (!host || !password) return null;
  const port = Number(process.env.LAVALINK_PORT || 2333);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("LAVALINK_PORT ไม่ถูกต้อง");
  return {
    id: process.env.LAVALINK_ID || "onking-main",
    host,
    port,
    authorization: password,
    secure: String(process.env.LAVALINK_SECURE || "false").toLowerCase() === "true",
    retryAmount: 5,
    retryDelay: 10000
  };
}

function sendRawData(data) {
  if (manager) manager.sendRawData(data);
}

async function initialize(client) {
  if (initialized) return true;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const node = nodeConfig();
    if (!node) {
      console.warn("ON KING MUSIC: ยังไม่ได้ตั้งค่า LAVALINK_HOST และ LAVALINK_PASSWORD — ระบบเพลงจะรอการเชื่อมต่อ Lavalink");
      return false;
    }
    manager = new LavalinkManager({
      nodes: [node],
      sendToShard: (guildId, payload) => {
        const guild = client.guilds.cache.get(guildId);
        if (guild) guild.shard.send(payload);
      },
      client: { id: client.user.id, username: client.user.username },
      autoSkip: true,
      playerOptions: {
        // Lavahost provides its own built-in search endpoint under the "search:" prefix.
        // Allow the custom source so lavalink-client does not fall back to ytsearch.
        defaultSearchPlatform: "search",
        allowCustomSources: true,
        applyVolumeAsFilter: false,
        onDisconnect: { autoReconnect: true, destroyPlayer: false },
        onEmptyQueue: { destroyAfterMs: 0 }
      },
      queueOptions: { maxPreviousTracks: 10 }
    });
    manager.on("nodeConnect", node => console.log("ON KING MUSIC: Lavalink connected:", node.id));
    manager.on("nodeError", (node, error) => console.error("ON KING MUSIC Lavalink node error:", node.id, error));
    manager.on("trackStart", (player, track) => {
      const channel = textChannels.get(player.guildId);
      if (channel) channel.send({ embeds: [nowPlayingEmbed(track, queues.get(player.guildId))], components: controlButtons() }).catch(() => {});
    });
    manager.on("trackError", (player, track, payload) => {
      console.error("ON KING MUSIC track error:", payload?.exception || payload);
    });
    manager.on("queueEnd", async player => {
      // Keep the text channel reference before finish() clears per-guild state.
      const channel = textChannels.get(player.guildId);
      await finish(player.guildId, client, false);
      if (channel) channel.send("คิวเพลงหมดแล้วครับ ON KING กลับห้องเสียงประจำให้แล้ว 👑").catch(() => {});
    });
    client.on("raw", sendRawData);
    await manager.init({ id: client.user.id, username: client.user.username });
    initialized = true;
    console.log("ON KING MUSIC: Lavalink manager initialized");
    return true;
  })();
  try { return await initPromise; }
  finally { initPromise = null; }
}

function getState(guildId) {
  if (!queues.has(guildId)) queues.set(guildId, { volume: 70, playlistName: null });
  return queues.get(guildId);
}

function controlButtons() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("okm:pause").setEmoji("⏸️").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("okm:resume").setEmoji("▶️").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("okm:skip").setEmoji("⏭️").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("okm:stop").setEmoji("⏹️").setStyle(ButtonStyle.Danger)
  )];
}

function nowPlayingEmbed(track, state) {
  const info = track?.info || {};
  return new EmbedBuilder()
    .setColor(0xD4AF37)
    .setTitle("👑 ON KING MUSIC • NOW PLAYING")
    .setDescription("**[" + (info.title || "ไม่ทราบชื่อเพลง") + "](" + (info.uri || "https://discord.com") + ")**\nศิลปิน: " + (info.author || "ไม่ระบุ"))
    .setThumbnail(info.artworkUrl || null)
    .addFields(
      { name: "เสียง", value: (state?.volume ?? 70) + "%", inline: true },
      { name: "แหล่งเพลง", value: info.sourceName || "ไม่ระบุ", inline: true }
    )
    .setFooter({ text: "ON KING COMMUNITY • MUSIC" });
}

function isSpotifyUrl(value) {
  return /^https?:\/\/open\.spotify\.com\//i.test(value);
}
function isYouTubePlaylist(value) {
  try {
    const u = new URL(value);
    return /(^|\.)youtube\.com$/i.test(u.hostname) && u.searchParams.has("list");
  } catch { return false; }
}
function isDirectUrl(value) {
  return /^https?:\/\//i.test(value);
}

async function loadTracks(player, query, requester) {
  // Lavahost exposes a provider-managed search source as "search:".
  // Configure it as the manager default and allow custom sources above;
  // player.search then preserves requester handling and direct URL resolution.
  const result = await player.search({ query, source: "search" }, requester);
  if (!result || !Array.isArray(result.tracks) || result.tracks.length === 0) {
    const detail = result?.exception?.message || result?.message || "ไม่พบเพลงจากแหล่งที่เลือก";
    throw new Error(detail);
  }
  const tracks = result.tracks;
  const isPlaylist = result.loadType === "playlist" || isYouTubePlaylist(query) || (isSpotifyUrl(query) && tracks.length > 1);
  return {
    tracks: tracks.slice(0, 300),
    playlistName: result.playlistInfo?.name || result.playlist?.name || (isPlaylist ? "Playlist" : null),
    isPlaylist,
    truncated: tracks.length > 300
  };
}

async function finish(guildId, client, sendNotice = true) {
  const player = manager?.getPlayer(guildId);
  if (player) {
    await player.destroy().catch(error => console.error("ON KING MUSIC destroy player:", error));
    manager.deletePlayer(guildId);
  }
  queues.delete(guildId);
  textChannels.delete(guildId);
  await require("./voice-presence").clearTemporaryVoiceChannel(client, guildId).catch(error => console.error("ON KING MUSIC restore voice:", error));
  if (sendNotice) console.log("ON KING MUSIC: stopped and restored permanent voice for", guildId);
}

async function handleCommand(i, client) {
  const guild = i.guild;
  if (!guild) { await i.reply({ content: "ใช้ระบบเพลงในเซิร์ฟเวอร์เท่านั้นครับ", ephemeral: true }); return true; }
  const name = i.commandName;

  if (name === "play") {
    const member = await guild.members.fetch(i.user.id).catch(() => null);
    const voice = member?.voice?.channel;
    if (!voice || !voice.isVoiceBased()) { await i.reply({ content: "กรุณาเข้าห้องเสียงก่อนใช้ /play ครับ", ephemeral: true }); return true; }
    const me = await guild.members.fetchMe();
    if (!voice.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak"])) {
      await i.reply({ content: "บอทต้องมีสิทธิ์ View Channel, Connect และ Speak ครับ", ephemeral: true }); return true;
    }
    await i.deferReply();
    let player = null;
    let createdPlayer = false;
    let switchedVoice = false;
    try {
      if (!await initialize(client) || !manager?.useable) throw new Error("ยังเชื่อมต่อ Lavalink ไม่สำเร็จ กรุณาตรวจสอบค่า LAVALINK_HOST / PORT / PASSWORD");
      const query = i.options.getString("query", true).trim();
      if (!query) throw new Error("กรุณาระบุชื่อเพลงหรือลิงก์เพลงครับ");
      const state = getState(guild.id);
      const existing = manager.getPlayer(guild.id);
      if (existing && existing.voiceChannelId && existing.voiceChannelId !== voice.id) {
        throw new Error("มีเพลงเล่นอยู่ในห้องเสียงอื่น กรุณาใช้ห้องเดียวกับบอทหรือหยุดเพลงก่อนครับ");
      }
      await require("./voice-presence").setTemporaryVoiceChannel(client, guild.id, voice.id);
      switchedVoice = true;
      player = existing || manager.createPlayer({
        guildId: guild.id,
        voiceChannelId: voice.id,
        textChannelId: i.channelId,
        selfDeaf: false,
        selfMute: false,
        volume: state.volume
      });
      createdPlayer = !existing;
      textChannels.set(guild.id, i.channel);
      await player.connect();
      const loaded = await loadTracks(player, query, i.user);
      for (const track of loaded.tracks) await player.queue.add(track);
      state.playlistName = loaded.playlistName;
      if (!player.playing) await player.play();
      const message = loaded.isPlaylist
        ? "เพิ่ม Playlist **" + loaded.playlistName + "** จำนวน " + loaded.tracks.length + " เพลงเข้าคิวแล้วครับ" + (loaded.truncated ? "\nหมายเหตุ: จำกัดการเพิ่มครั้งละ 300 เพลงเพื่อป้องกันภาระโฮสต์" : "")
        : "เพิ่มเพลง **" + (loaded.tracks[0].info?.title || "เพลง") + "** เข้าคิวแล้วครับ";
      await i.editReply(message);
    } catch (error) {
      console.error("ON KING MUSIC /play:", error);
      // Roll back a failed first request so the bot is not stranded in a temporary voice channel.
      if (createdPlayer && player) {
        await player.destroy().catch(() => {});
        manager?.deletePlayer(guild.id);
      }
      if (switchedVoice && (!player || createdPlayer)) {
        queues.delete(guild.id);
        textChannels.delete(guild.id);
        await require("./voice-presence").clearTemporaryVoiceChannel(client, guild.id).catch(restoreError =>
          console.error("ON KING MUSIC rollback voice:", restoreError)
        );
      }
      await i.editReply("เล่นเพลงไม่สำเร็จ: " + error.message).catch(() => {});
    }
    return true;
  }

  const player = manager?.getPlayer(guild.id);
  const state = getState(guild.id);
  if (name === "pause") {
    if (player?.playing) { await player.pause(); await i.reply("พักเพลงแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงกำลังเล่นครับ", ephemeral: true });
    return true;
  }
  if (name === "resume") {
    if (player) { await player.resume(); await i.reply("เล่นเพลงต่อแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงให้เล่นต่อครับ", ephemeral: true });
    return true;
  }
  if (name === "skip") {
    if (player?.playing) { await player.skip(); await i.reply("ข้ามเพลงแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงให้ข้ามครับ", ephemeral: true });
    return true;
  }
  if (name === "queue") {
    const current = player?.queue?.current;
    const upcoming = player?.queue?.tracks || [];
    const lines = upcoming.slice(0, 15).map((track, index) => (index + 1) + ". " + (track.info?.title || "ไม่ทราบชื่อ"));
    await i.reply({
      embeds: [new EmbedBuilder().setColor(0xD4AF37).setTitle("👑 ON KING MUSIC • QUEUE")
        .setDescription("กำลังเล่น: " + (current?.info?.title || "ไม่มี") + "\n\n" + (lines.join("\n") || "ไม่มีเพลงถัดไป")
          + (upcoming.length > 15 ? "\nและอีก " + (upcoming.length - 15) + " เพลง" : ""))],
      ephemeral: true
    });
    return true;
  }
  if (name === "volume") {
    state.volume = i.options.getInteger("level", true);
    if (player) await player.setVolume(state.volume);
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
  if (!i.isButton() || !i.customId.startsWith("okm:")) return false;
  const player = manager?.getPlayer(i.guildId);
  if (!player) { await i.reply({ content: "ไม่มีเพลงกำลังเล่นครับ", ephemeral: true }); return true; }
  const action = i.customId.slice(4);
  if (action === "pause") await player.pause();
  else if (action === "resume") await player.resume();
  else if (action === "skip") await player.skip();
  else if (action === "stop") await finish(i.guildId, client, true);
  await i.reply({ content: "รับคำสั่งแล้วครับ", ephemeral: true });
  return true;
}

module.exports = { commands, initialize, sendRawData, handleInteraction };
