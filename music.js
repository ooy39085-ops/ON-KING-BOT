const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ChannelType, PermissionFlagsBits } = require("discord.js");
const { LavalinkManager } = require("lavalink-client");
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
function formatTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "LIVE";
  const n = Math.floor(ms / 1000);
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}
function favoriteList(guildId, userId) {
  musicData.favorites[guildId] ||= {};
  musicData.favorites[guildId][userId] ||= [];
  return musicData.favorites[guildId][userId];
}

const queues = new Map();
const textChannels = new Map();
// Latest requested destination while the current voice room is still occupied.
const pendingVoiceTargets = new Map();
const requestChains = new Map();
const controlMessages = new Map();
const progressTimers = new Map();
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
  new SlashCommandBuilder().setName("stopmusic").setDescription("หยุดเพลงและกลับห้องเสียงประจำ"),
  new SlashCommandBuilder().setName("music").setDescription("เปิดเมนู ON KING MUSIC"),
  new SlashCommandBuilder()
    .setName("music-setup")
    .setDescription("ตั้งค่าห้องฝากเพลงและห้องเสียงสำหรับ ON KING MUSIC")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption(o => o.setName("request_channel").setDescription("ห้องข้อความสำหรับฝากเพลง").addChannelTypes(ChannelType.GuildText).setRequired(true))
    .addChannelOption(o => o.setName("voice_channel").setDescription("ห้องเสียงที่บอทจะเปิดเพลง").addChannelTypes(ChannelType.GuildVoice).setRequired(true))
].map(x => x.toJSON());

function nodeConfig() {
  const host = process.env.LAVALINK_HOST;
  const password = process.env.LAVALINK_SERVER_PASSWORD;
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
      console.warn("ON KING MUSIC: ยังไม่ได้ตั้งค่า LAVALINK_HOST และ LAVALINK_SERVER_PASSWORD — ระบบเพลงจะรอการเชื่อมต่อ Lavalink");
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
    // Catch transport errors emitted by the internal NodeManager. Without this
    // listener, EventEmitter treats "error" as fatal and can terminate the bot.
    manager.nodeManager.on("error", (node, error, payload) => {
      const causes = Array.isArray(error?.errors)
        ? error.errors.map(item => ({
            name: item?.name,
            message: item?.message || String(item),
            code: item?.code,
            errno: item?.errno,
            syscall: item?.syscall,
            address: item?.address,
            port: item?.port
          }))
        : undefined;
      console.error("ON KING MUSIC Lavalink connection error (handled):", {
        nodeId: node?.id || "unknown",
        name: error?.name,
        message: error?.message || String(error),
        code: error?.code,
        causes,
        stack: error?.stack,
        payload
      });
    });
    manager.on("nodeConnect", node => console.log("ON KING MUSIC: Lavalink connected:", node.id));
    manager.on("nodeError", (node, error) => console.error("ON KING MUSIC Lavalink node error:", node.id, error));
    manager.on("trackStart", async (player, track) => {
      if (manager?.getPlayer(player.guildId) !== player) return;
      const info = track?.info || {};
      console.log("ON KING MUSIC: trackStart received", {
        guildId: player.guildId,
        voiceChannelId: player.voiceChannelId,
        title: info.title || "unknown"
      });
      const key = info.uri || info.identifier || info.title || "unknown";
      musicData.stats[player.guildId] ||= {};
      const item = musicData.stats[player.guildId][key] || { title: info.title || "ไม่ทราบชื่อเพลง", plays: 0 };
      item.title = info.title || item.title;
      item.plays += 1;
      item.lastPlayedAt = new Date().toISOString();
      musicData.stats[player.guildId][key] = item;
      saveMusicData();
      await setVoiceChannelSongStatus(client, player.voiceChannelId, info.title);
      await publishNowPlaying(player, track);
      startProgressUpdates(player);
    });
    manager.on("trackStuck", (player, track, payload) => {
      console.error("ON KING MUSIC track stuck:", {
        guildId: player?.guildId,
        title: track?.info?.title,
        thresholdMs: payload?.thresholdMs,
        cause: payload?.cause
      });
    });
    manager.on("trackError", (player, track, payload) => {
      console.error("ON KING MUSIC track error:", {
        guildId: player?.guildId,
        title: track?.info?.title,
        exception: payload?.exception || payload
      });
    });
    manager.on("playerSocketClose", (player, payload) => {
      console.error("ON KING MUSIC voice socket closed:", {
        guildId: player?.guildId,
        voiceChannelId: player?.voiceChannelId,
        payload
      });
    });
    manager.on("queueEnd", async player => {
      // Ignore late events from a player that has already been replaced by a
      // newer request in another voice room.
      if (manager?.getPlayer(player.guildId) !== player) return;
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

function controlButtons(player, state) {
  const paused = Boolean(player?.paused);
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

async function setVoiceChannelSongStatus(client, channelId, title) {
  if (!channelId) return;
  const status = title ? ("🎵 " + String(title)).slice(0, 500) : null;
  try {
    await client.rest.put(`/channels/${channelId}/voice-status`, {
      body: { status }
    });
  } catch (error) {
    console.warn("ON KING MUSIC: ตั้ง Voice Channel Status ไม่สำเร็จ:", error?.message || error);
  }
}

function startProgressUpdates(player) {
  const guildId = player.guildId;
  if (progressTimers.has(guildId)) clearInterval(progressTimers.get(guildId));

  let updating = false;
  const timer = setInterval(async () => {
    const current = manager?.getPlayer(guildId);
    const message = controlMessages.get(guildId);
    if (!current || current !== player || !message || !current.queue?.current || updating) return;

    updating = true;
    try {
      const track = current.queue.current;
      const position = Number(current.position || 0);
      await message.edit({
        embeds: [nowPlayingEmbed(track, getState(guildId), position)],
        components: controlButtons(current, getState(guildId))
      });
    } catch (error) {
      console.warn("ON KING MUSIC progress update failed:", error?.message || error);
    } finally {
      updating = false;
    }
  }, 10000);

  if (typeof timer.unref === "function") timer.unref();
  progressTimers.set(guildId, timer);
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

async function lookupLyrics(track) {
  const info = track?.info || {};
  const title = String(info.title || "").replace(/\\s*\\([^)]*\\)/g, "").trim();
  const artist = String(info.author || "").split(/[,-]/)[0].trim();
  const params = new URLSearchParams({ track_name: title, artist_name: artist });
  const response = await fetch("https://lrclib.net/api/search?" + params, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("บริการเนื้อเพลงไม่พร้อมใช้งาน");
  const results = await response.json();
  return Array.isArray(results) ? results.find(x => x.plainLyrics || x.syncedLyrics) || null : null;
}

async function publishNowPlaying(player, track) {
  const channel = textChannels.get(player.guildId);
  if (!channel) return;
  const state = getState(player.guildId);
  const payload = { embeds: [nowPlayingEmbed(track, state)], components: controlButtons(player, state) };
  const previous = controlMessages.get(player.guildId);
  try {
    // Post a fresh panel at the bottom whenever a new track starts.
    // Send first, then remove the previous panel so a send failure never
    // leaves the channel without its music controls.
    const latest = await channel.send(payload);
    controlMessages.set(player.guildId, latest);
    if (previous) await previous.delete().catch(error =>
      console.warn("ON KING MUSIC old control panel cleanup:", error?.message || error)
    );
  } catch (error) {
    console.error("ON KING MUSIC control panel publish failed:", error.message);
  }
}

async function refreshControlMessage(guildId, player) {
  const message = controlMessages.get(guildId);
  if (!message || !player) return;
  try { await message.edit({ components: controlButtons(player, getState(guildId)) }); }
  catch (error) { console.error("ON KING MUSIC control panel refresh failed:", error.message); }
}

async function closeControlMessage(guildId, content = "⏹️ เพลงจบแล้วครับ") {
  const message = controlMessages.get(guildId);
  if (message) {
    await message.edit({ content, embeds: [], components: [] }).catch(() => {});
    controlMessages.delete(guildId);
  }
}

function queueEmbed(player) {
  const current = player?.queue?.current;
  const upcoming = player?.queue?.tracks || [];
  const lines = upcoming.slice(0, 15).map((track, index) => (index + 1) + ". " + (track.info?.title || "ไม่ทราบชื่อเพลง"));
  return new EmbedBuilder().setColor(0xD4AF37).setTitle("👑 ON KING MUSIC • QUEUE")
    .setDescription("กำลังเล่น: " + (current?.info?.title || "ไม่มี") + "\n\n" + (lines.join("\n") || "ไม่มีเพลงถัดไป")
      + (upcoming.length > 15 ? "\nและอีก " + (upcoming.length - 15) + " เพลง" : ""));
}

function nowPlayingEmbed(track, state, position = 0) {
  const info = track?.info || {};
  const duration = Number(info.duration || 0);
  const progress = duration > 0 ? Math.max(0, Math.min(12, Math.round((position / duration) * 12))) : 0;
  const bar = duration > 0 ? "▬".repeat(progress) + "🔘" + "▬".repeat(12 - progress) : "🔴 LIVE";
  return new EmbedBuilder()
    .setColor(0xD4AF37)
    .setTitle("👑 ON KING MUSIC • NOW PLAYING")
    .setDescription("**[" + (info.title || "ไม่ทราบชื่อเพลง") + "](" + (info.uri || "https://discord.com") + ")**\nศิลปิน: " + (info.author || "ไม่ระบุ"))
    .setThumbnail(info.artworkUrl || null)
    .addFields(
      { name: "ความคืบหน้า", value: bar + "\n" + formatTime(position) + " / " + formatTime(duration), inline: false },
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

function decodeXml(value) {
  return String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function youtubeUrlInfo(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    if (!["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(host)) return null;
    const listId = url.searchParams.get("list");
    let videoId = null;
    if (host === "youtu.be") videoId = url.pathname.split("/").filter(Boolean)[0] || null;
    else if (url.pathname === "/watch") videoId = url.searchParams.get("v");
    else {
      const match = url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/i);
      videoId = match?.[1] || null;
    }
    return { url: url.toString(), listId, videoId };
  } catch { return null; }
}

async function fetchYouTubeTitle(url) {
  const endpoint = "https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(url);
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("อ่านชื่อวิดีโอ YouTube ไม่สำเร็จ (HTTP " + response.status + ")");
  const data = await response.json();
  const title = [data.title, data.author_name].filter(Boolean).join(" ");
  if (!title) throw new Error("YouTube ไม่ส่งชื่อวิดีโอกลับมา");
  return title;
}

async function fetchYouTubePlaylist(listId) {
  const endpoint = "https://www.youtube.com/feeds/videos.xml?playlist_id=" + encodeURIComponent(listId);
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("อ่าน Playlist YouTube ไม่สำเร็จ (HTTP " + response.status + ")");
  const xml = await response.text();
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map(match => {
    const block = match[1];
    const title = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
    const videoId = block.match(/<yt:videoId>([\s\S]*?)<\/yt:videoId>/i)?.[1];
    return { title: decodeXml(title), videoId: decodeXml(videoId) };
  }).filter(item => item.title && item.videoId);
  if (!entries.length) throw new Error("Playlist นี้ไม่มีวิดีโอที่เปิดให้เข้าถึง หรือ YouTube ไม่ส่งรายการกลับมา");
  return entries.slice(0, 15);
}

async function searchYouTubeTitle(player, title, requester) {
  const result = await player.search({ query: title }, requester);
  const track = result?.tracks?.[0];
  if (!track) return null;
  return track;
}

async function loadTracks(player, query, requester) {
  const youtube = youtubeUrlInfo(query);
  if (youtube) {
    if (youtube.listId) {
      const entries = await fetchYouTubePlaylist(youtube.listId);
      const tracks = [];
      // Lavahost resolves YouTube by search, not by a direct YouTube URL.
      // Resolve playlist entries by title with a small fixed cap to avoid flooding the node.
      for (const entry of entries) {
        const track = await searchYouTubeTitle(player, entry.title, requester);
        if (track) tracks.push(track);
      }
      if (!tracks.length) throw new Error("ค้นหาเพลงจาก Playlist นี้ไม่พบครับ");
      return {
        tracks,
        playlistName: "YouTube Playlist",
        isPlaylist: true,
        truncated: entries.length >= 15,
        truncatedMessage: "หมายเหตุ: Lavahost ส่งรายการ Playlist มาให้สูงสุด 15 เพลงต่อครั้งในวิธีสำรองนี้"
      };
    }
    if (!youtube.videoId) throw new Error("ลิงก์ YouTube นี้ไม่พบรหัสวิดีโอครับ");
    const title = await fetchYouTubeTitle(youtube.url);
    const track = await searchYouTubeTitle(player, title, requester);
    if (!track) throw new Error("Lavahost ค้นหาเพลงจากชื่อวิดีโอ YouTube นี้ไม่พบครับ");
    return { tracks: [track], playlistName: null, isPlaylist: false, truncated: false };
  }

  // Preserve Lavahost's native direct URL handling for Spotify, Tidal and Deezer,
  // plus built-in text search for ordinary song names.
  const result = await player.search({ query }, requester);
  if (!result || !Array.isArray(result.tracks) || result.tracks.length === 0) {
    const detail = result?.exception?.message || result?.message || "ไม่พบเพลงจากแหล่งที่เลือก";
    throw new Error(detail);
  }
  const tracks = result.tracks;
  const isPlaylist = result.loadType === "playlist" || (isSpotifyUrl(query) && tracks.length > 1);
  return {
    tracks: tracks.slice(0, 300),
    playlistName: result.playlistInfo?.name || result.playlist?.name || (isPlaylist ? "Playlist" : null),
    isPlaylist,
    truncated: tracks.length > 300
  };
}

async function finish(guildId, client, sendNotice = true) {
  pendingVoiceTargets.delete(guildId);
  if (progressTimers.has(guildId)) {
    clearInterval(progressTimers.get(guildId));
    progressTimers.delete(guildId);
  }
  await closeControlMessage(guildId, "⏹️ หยุดเพลงแล้วครับ ON KING กลับห้องเสียงประจำให้แล้ว 👑");
  const player = manager?.getPlayer(guildId);
  if (player) {
    await setVoiceChannelSongStatus(client, player.voiceChannelId, null);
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
    musicData.settings[guild.id] = {
      requestChannelId: requestChannel.id,
      voiceChannelId: voiceChannel.id
    };
    saveMusicData();
    await i.reply({
      content: "ตั้งค่าห้องฝากเพลง ON KING สำเร็จแล้วครับ 👑\\nห้องฝากเพลง: " + requestChannel + "\\nห้องเปิดเพลง: " + voiceChannel + "\\nสมาชิกพิมพ์ชื่อเพลงหรือลิงก์ในห้องฝากเพลงได้เลยครับ",
      ephemeral: true
    });
    return true;
  }

  if (name === "music") {
    await i.reply({ content: "👑 **ON KING MUSIC • เมนูพิเศษ**\\nเลือกเมนูที่ต้องการได้เลยครับ", components: musicMenuRows(), ephemeral: true });
    return true;
  }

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
      await i.editReply(message.replace("หมายเหตุ: จำกัดการเพิ่มครั้งละ 300 เพลงเพื่อป้องกันภาระโฮสต์", loaded.truncatedMessage || "หมายเหตุ: จำกัดการเพิ่มครั้งละ 300 เพลงเพื่อป้องกันภาระโฮสต์"));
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
    if (player?.playing) { await player.pause(); await refreshControlMessage(guild.id, player); await i.reply("พักเพลงแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงกำลังเล่นครับ", ephemeral: true });
    return true;
  }
  if (name === "resume") {
    if (player) { await player.resume(); await refreshControlMessage(guild.id, player); await i.reply("เล่นเพลงต่อแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงให้เล่นต่อครับ", ephemeral: true });
    return true;
  }
  if (name === "skip") {
    if (player?.playing) { await player.skip(); await i.reply("ข้ามเพลงแล้วครับ"); }
    else await i.reply({ content: "ไม่มีเพลงให้ข้ามครับ", ephemeral: true });
    return true;
  }
  if (name === "queue") {
    await i.reply({ embeds: [queueEmbed(player)], ephemeral: true });
    return true;
  }
  if (name === "volume") {
    state.volume = i.options.getInteger("level", true);
    if (player) { await player.setVolume(state.volume); await refreshControlMessage(guild.id, player); }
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
    const player = manager?.getPlayer(i.guildId);
    const track = player?.queue?.current;
    if (action === "favorite_list") {
      const list = favoriteList(i.guildId, i.user.id);
      const description = list.length ? list.slice(0, 20).map((x, n) => (n + 1) + ". **" + x.title + "**").join("\\n") : "ยังไม่มีเพลงโปรดครับ";
      await i.reply({ content: "💛 **เพลงโปรดของคุณ**\\n" + description, ephemeral: true });
      return true;
    }
    if (action === "favorite_play") {
      const saved = favoriteList(i.guildId, i.user.id);
      if (!saved.length) return i.reply({ content: "คุณยังไม่มีเพลงโปรดให้เปิดครับ", ephemeral: true });
      const member = await i.guild.members.fetch(i.user.id).catch(() => null);
      if (!member?.voice?.channelId || member.voice.channelId !== player?.voiceChannelId) {
        return i.reply({ content: "กรุณาอยู่ในห้องเสียงเดียวกับบอทก่อนเปิดเพลงโปรดครับ", ephemeral: true });
      }
      await i.deferReply({ ephemeral: true });
      let added = 0;
      for (const item of saved.slice(0, 30)) {
        try {
          const result = await player.search({ query: item.uri || item.title }, i.user);
          const found = result?.tracks?.[0];
          if (found) { await player.queue.add(found); added += 1; }
        } catch (error) { console.warn("ON KING MUSIC favorite load:", error.message); }
      }
      if (added && !player.playing) await player.play();
      await i.editReply(added ? "▶️ เพิ่มเพลงโปรด " + added + " เพลงเข้าคิวแล้วครับ" : "ไม่สามารถโหลดเพลงโปรดได้ครับ");
      return true;
    }
    if (action === "stats") {
      const list = Object.values(musicData.stats[i.guildId] || {}).sort((a, b) => b.plays - a.plays).slice(0, 10);
      const description = list.length ? list.map((x, n) => (n + 1) + ". **" + x.title + "** — " + x.plays + " ครั้ง").join("\\n") : "ยังไม่มีสถิติครับ";
      await i.reply({ content: "🏆 **เพลงยอดนิยมของเซิร์ฟเวอร์**\\n" + description, ephemeral: true });
      return true;
    }
    if (!player || !track) {
      await i.reply({ content: "ตอนนี้ไม่มีเพลงกำลังเล่นครับ", ephemeral: true });
      return true;
    }
    const member = await i.guild.members.fetch(i.user.id).catch(() => null);
    if (!member?.voice?.channelId || member.voice.channelId !== player.voiceChannelId) {
      await i.reply({ content: "กรุณาอยู่ในห้องเสียงเดียวกับบอทก่อนใช้เมนูนี้ครับ", ephemeral: true });
      return true;
    }
    if (action === "lyrics") {
      await i.deferReply({ ephemeral: true });
      try {
        const lyric = await lookupLyrics(track);
        if (!lyric) return i.editReply("ไม่พบเนื้อเพลงนี้ครับ");
        const body = String(lyric.plainLyrics || lyric.syncedLyrics).slice(0, 3800);
        await i.editReply("🎤 **" + (lyric.trackName || track.info.title) + " — " + (lyric.artistName || track.info.author || "") + "**\\n" + body);
      } catch (error) { await i.editReply("ค้นหาเนื้อเพลงไม่สำเร็จ: " + error.message); }
      return true;
    }
    if (action === "shuffle") {
      if (typeof player.queue.shuffle !== "function") return i.reply({ content: "ระบบคิวเพลงนี้ยังไม่รองรับการสุ่มครับ", ephemeral: true });
      await player.queue.shuffle();
      await i.reply({ content: "🔀 สุ่มลำดับเพลงในคิวแล้วครับ", ephemeral: true });
      return true;
    }
    if (action.startsWith("repeat_")) {
      const mode = action === "repeat_track" ? "track" : action === "repeat_queue" ? "queue" : "off";
      if (typeof player.setRepeatMode !== "function") return i.reply({ content: "ระบบเล่นซ้ำยังไม่รองรับในเวอร์ชัน Lavalink นี้ครับ", ephemeral: true });
      await player.setRepeatMode(mode);
      await i.reply({ content: "ตั้งค่าเล่นซ้ำเป็น **" + (mode === "track" ? "เพลงนี้" : mode === "queue" ? "ทั้งคิว" : "ปิด") + "** แล้วครับ", ephemeral: true });
      return true;
    }
    if (action === "favorite_save") {
      const list = favoriteList(i.guildId, i.user.id);
      const info = track.info || {};
      const key = info.uri || info.identifier || info.title;
      if (!list.some(x => x.key === key)) {
        list.push({ key, title: info.title || "ไม่ทราบชื่อเพลง", uri: info.uri || null });
        saveMusicData();
      }
      await i.reply({ content: "💛 บันทึกเพลงนี้ไว้ในเพลงโปรดแล้วครับ", ephemeral: true });
      return true;
    }
  }
  if (!i.isButton() || !i.customId.startsWith("okm:")) return false;
  const player = manager?.getPlayer(i.guildId);
  if (!player) { await i.reply({ content: "ไม่มีเพลงกำลังเล่นครับ", ephemeral: true }); return true; }
  const member = await i.guild.members.fetch(i.user.id).catch(() => null);
  if (!member?.voice?.channelId || member.voice.channelId !== player.voiceChannelId) {
    await i.reply({ content: "กรุณาอยู่ในห้องเสียงเดียวกับบอทก่อนใช้ปุ่มควบคุมเพลงครับ", ephemeral: true });
    return true;
  }
  const action = i.customId.slice(4);
  const state = getState(i.guildId);
  if (action === "toggle" || action === "pause" || action === "resume") {
    if (action === "pause" || (action === "toggle" && !player.paused)) await player.pause();
    else await player.resume();
    await i.update({ components: controlButtons(player, state) });
    return true;
  }
  if (action === "skip") { await i.deferUpdate(); await player.skip(); return true; }
  if (action === "vol_down" || action === "vol_up") {
    state.volume = Math.max(0, Math.min(100, state.volume + (action === "vol_up" ? 10 : -10)));
    await player.setVolume(state.volume);
    await i.update({ embeds: [nowPlayingEmbed(player.queue?.current, state)], components: controlButtons(player, state) });
    return true;
  }
  if (action === "queue") { await i.reply({ embeds: [queueEmbed(player)], ephemeral: true }); return true; }
  if (action === "stop") { await i.deferUpdate(); await finish(i.guildId, client, true); return true; }
  await i.reply({ content: "ไม่รู้จักคำสั่งควบคุมนี้ครับ", ephemeral: true });
  return true;
}

async function movePlayerToVoiceChannel(client, guildId, player, targetChannelId) {
  const oldChannelId = player?.voiceChannelId;
  if (!player || !targetChannelId || oldChannelId === targetChannelId) return false;

  const guild = client.guilds.cache.get(guildId);
  const target = guild
    ? await guild.channels.fetch(targetChannelId).catch(() => null)
    : null;
  if (!target || !target.isVoiceBased()) {
    pendingVoiceTargets.delete(guildId);
    return false;
  }

  const me = await guild.members.fetchMe();
  if (!target.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak"])) {
    throw new Error("บอทไม่มีสิทธิ์เข้าห้องเสียงปลายทางครับ");
  }

  const voicePresence = require("./voice-presence");
  await voicePresence.setTemporaryVoiceChannel(client, guildId, target.id);
  try {
    await player.changeVoiceState({ voiceChannelId: target.id });
    pendingVoiceTargets.delete(guildId);
    return true;
  } catch (error) {
    if (oldChannelId) {
      await voicePresence.setTemporaryVoiceChannel(client, guildId, oldChannelId).catch(() => {});
    }
    throw error;
  }
}

async function handleVoiceStateUpdate(oldState, newState, client) {
  if (!oldState?.guild || !oldState.channelId || oldState.channelId === newState.channelId) return false;

  const guildId = oldState.guild.id;
  const player = manager?.getPlayer(guildId);
  if (!player || player.voiceChannelId !== oldState.channelId) return false;

  // Only move after every human has left the room the bot is currently using.
  const remainingHumans = [...(oldState.channel?.members?.values() || [])]
    .filter(member => !member.user?.bot);
  if (remainingHumans.length > 0) return false;

  const targetId = pendingVoiceTargets.get(guildId);
  if (!targetId || targetId === player.voiceChannelId) return false;

  const guild = oldState.guild;
  const target = await guild.channels.fetch(targetId).catch(() => null);
  if (!target || !target.isVoiceBased()) {
    pendingVoiceTargets.delete(guildId);
    return false;
  }

  // Do not move to a room that the requesting member has already left.
  const targetHasMembers = [...target.members.values()].some(member => !member.user?.bot);
  if (!targetHasMembers) {
    pendingVoiceTargets.delete(guildId);
    return false;
  }

  try {
    const moved = await movePlayerToVoiceChannel(client, guildId, player, target.id);
    if (moved) {
      const noticeChannel = textChannels.get(guildId);
      if (noticeChannel) {
        await noticeChannel.send("👑 ห้องเดิมไม่มีสมาชิกแล้ว ON KING MUSIC ย้ายไปยังห้องเสียงที่มีคนฝากเพลงล่าสุดเรียบร้อยครับ").catch(() => {});
      }
    }
    return moved;
  } catch (error) {
    console.error("ON KING MUSIC auto voice move failed:", error);
    return false;
  }
}

async function processMusicRequest(message, client) {
  if (!message?.guild || message.author?.bot) return false;
  const config = musicData.settings?.[message.guild.id];
  if (!config?.requestChannelId || message.channelId !== config.requestChannelId) return false;

  const query = String(message.content || "").trim();
  if (!query) return false;

  let player = null;
  let createdPlayer = false;
  let switchedVoice = false;
  try {
    if (!await initialize(client) || !manager?.useable) {
      await message.reply("ระบบเพลงยังเชื่อมต่อ Lavalink ไม่สำเร็จครับ กรุณาแจ้งแอดมินตรวจสอบระบบ").catch(() => {});
      return true;
    }

    const member = await message.guild.members.fetch(message.author.id).catch(() => null);
    const voiceChannel = member?.voice?.channel;
    if (!voiceChannel || !voiceChannel.isVoiceBased()) {
      await message.reply("ก่อนฝากเพลง กรุณาเข้าห้องเสียงที่ต้องการฟังเพลงก่อนนะครับ 👑").catch(() => {});
      return true;
    }
    const me = await message.guild.members.fetchMe();
    if (!voiceChannel.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak"])) {
      await message.reply("บอทยังไม่มีสิทธิ์เข้าหรือพูดในห้องเสียงของคุณครับ").catch(() => {});
      return true;
    }

    const existing = manager.getPlayer(message.guild.id);
    const movingToRequester = Boolean(existing?.voiceChannelId && existing.voiceChannelId !== voiceChannel.id);

    // Resolve the requested track BEFORE interrupting the current session.
    // If search fails, the current song and queue remain untouched.
    let searchPlayer = existing;
    if (searchPlayer) await searchPlayer.connect();
    else {
      await require("./voice-presence").setTemporaryVoiceChannel(client, message.guild.id, voiceChannel.id);
      switchedVoice = true;
      searchPlayer = manager.createPlayer({
        guildId: message.guild.id,
        voiceChannelId: voiceChannel.id,
        textChannelId: message.channelId,
        selfDeaf: false,
        selfMute: false,
        volume: getState(message.guild.id).volume
      });
      createdPlayer = true;
      player = searchPlayer;
      await searchPlayer.connect();
    }

    const loaded = await loadTracks(searchPlayer, query, message.author);
    const requestedTracks = loaded.isPlaylist ? loaded.tracks.slice(0, 25) : loaded.tracks.slice(0, 1);
    if (!requestedTracks.length) throw new Error("ไม่พบเพลงที่ต้องการครับ");

    // A request from another voice room takes priority: stop the old session,
    // discard its remaining queue, and start a fresh player in the latest
    // requester's room. Requests from the same room are appended normally.
    if (movingToRequester) {
      pendingVoiceTargets.delete(message.guild.id);
      await setVoiceChannelSongStatus(client, existing.voiceChannelId, null);
      await existing.destroy();
      manager.deletePlayer(message.guild.id);
      await require("./voice-presence").setTemporaryVoiceChannel(client, message.guild.id, voiceChannel.id);
      switchedVoice = true;
      player = manager.createPlayer({
        guildId: message.guild.id,
        voiceChannelId: voiceChannel.id,
        textChannelId: message.channelId,
        selfDeaf: false,
        selfMute: false,
        volume: getState(message.guild.id).volume
      });
      createdPlayer = true;
      await player.connect();
    } else {
      player = searchPlayer;
    }

    textChannels.set(message.guild.id, message.channel);

    const queued = movingToRequester ? [] : (player.queue?.tracks || []);
    const current = movingToRequester ? null : player.queue?.current;
    const existingKeys = new Set([current, ...queued].filter(Boolean).map(track => {
      const info = track.info || {};
      return info.uri || info.identifier || info.title;
    }));
    const freshTracks = requestedTracks.filter(track => {
      const info = track.info || {};
      const key = info.uri || info.identifier || info.title;
      if (!key || existingKeys.has(key)) return false;
      existingKeys.add(key);
      return true;
    });
    if (!freshTracks.length) {
      await message.reply("เพลงนี้อยู่ในคิวแล้วครับ ไม่เพิ่มเพลงซ้ำให้ 👑").catch(() => {});
      return true;
    }
    if (queued.length + freshTracks.length > 100) {
      await message.reply("คิวเพลงเต็มแล้วครับ (สูงสุด 100 เพลง) รอให้เพลงเล่นไปก่อนนะครับ").catch(() => {});
      return true;
    }

    for (const track of freshTracks) await player.queue.add(track);

    // lavalink-client 2.x starts the queue when the player is not playing.
    // queue.current may already be populated even when playback has stopped,
    // so it must not be used as the playback guard.
    if (!player.playing) {
      console.log("ON KING MUSIC: starting queued track", {
        guildId: message.guild.id,
        voiceChannelId: player.voiceChannelId,
        queueSize: player.queue?.tracks?.length || 0,
        currentTrack: player.queue?.current?.info?.title || null,
        playing: player.playing,
        paused: player.paused,
        nodeConnected: Boolean(player.node?.connected)
      });
      await player.play();
      console.log("ON KING MUSIC: play command sent", {
        guildId: message.guild.id,
        playing: player.playing,
        currentTrack: player.queue?.current?.info?.title || null
      });
    } else {
      console.log("ON KING MUSIC: appended to active playback", {
        guildId: message.guild.id,
        currentTrack: player.queue?.current?.info?.title || null,
        queueSize: player.queue?.tracks?.length || 0
      });
    }

    const first = freshTracks[0];
    const info = first.info || {};
    const embed = new EmbedBuilder()
      .setColor(0xD4AF37)
      .setTitle(movingToRequester ? "🎵 เปลี่ยนห้องและเริ่มเพลงล่าสุดแล้ว" : "🎵 เพิ่มเพลงเข้าคิวแล้ว")
      .setDescription("**" + (info.title || "ไม่ทราบชื่อเพลง") + "**" + (info.uri ? "\n" + info.uri : ""))
      .addFields(
        { name: "ผู้ฝากเพลง", value: message.author.toString(), inline: true },
        { name: "จำนวนที่เพิ่ม", value: String(freshTracks.length) + " เพลง", inline: true }
      )
      .setFooter({ text: "ON KING COMMUNITY • MUSIC REQUEST" });
    if (movingToRequester) {
      embed.addFields({ name: "สถานะห้องเสียง", value: "ผู้ฝากล่าสุดอยู่คนละห้อง บอทหยุดเพลงเดิม ล้างคิวเดิม และย้ายมาเปิดเพลงของคุณแล้วครับ 👑", inline: false });
    }
    await message.reply({ embeds: [embed], allowedMentions: { repliedUser: false } }).catch(() => {});
    return true;
  } catch (error) {
    console.error("ON KING MUSIC request error:", error);
    if (createdPlayer && player) {
      await player.destroy().catch(() => {});
      manager?.deletePlayer(message.guild.id);
    }
    if (switchedVoice && (!player || createdPlayer)) {
      queues.delete(message.guild.id);
      textChannels.delete(message.guild.id);
      await require("./voice-presence").clearTemporaryVoiceChannel(client, message.guild.id).catch(restoreError =>
        console.error("ON KING MUSIC request rollback:", restoreError)
      );
    }
    await message.reply("เพิ่มเพลงไม่สำเร็จครับ: " + String(error.message || error).slice(0, 500)).catch(() => {});
    return true;
  }
}

async function handleMessage(message, client) {
  if (!message?.guild) return false;
  const guildId = message.guild.id;
  const previous = requestChains.get(guildId) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => processMusicRequest(message, client));
  requestChains.set(guildId, current);
  try {
    return await current;
  } finally {
    if (requestChains.get(guildId) === current) requestChains.delete(guildId);
  }
}

module.exports = { commands, initialize, sendRawData, handleInteraction, handleMessage, handleVoiceStateUpdate };
