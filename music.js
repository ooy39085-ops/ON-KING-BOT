const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { createAudioPlayer, createAudioResource, AudioPlayerStatus, NoSubscriberBehavior, getVoiceConnection } = require("@discordjs/voice");
const play = require("play-dl");
const queues = new Map();
const players = new Map();
const commands = [
  new SlashCommandBuilder().setName("play").setDescription("ค้นหาและเล่นเพลง").addStringOption(o => o.setName("query").setDescription("ชื่อเพลงหรือลิงก์ YouTube").setRequired(true)),
  new SlashCommandBuilder().setName("pause").setDescription("พักเพลง"),
  new SlashCommandBuilder().setName("resume").setDescription("เล่นเพลงต่อ"),
  new SlashCommandBuilder().setName("skip").setDescription("ข้ามเพลง"),
  new SlashCommandBuilder().setName("queue").setDescription("ดูคิวเพลง"),
  new SlashCommandBuilder().setName("volume").setDescription("ปรับเสียง").addIntegerOption(o => o.setName("level").setDescription("ระดับเสียง 0 ถึง 100").setMinValue(0).setMaxValue(100).setRequired(true)),
  new SlashCommandBuilder().setName("stopmusic").setDescription("หยุดเพลงและกลับห้องเสียงประจำ")
].map(x => x.toJSON());
function getQueue(id) {
  if (!queues.has(id)) queues.set(id, { tracks: [], current: null, volume: 70, loop: false, channel: null });
  return queues.get(id);
}
function embed(data) {
  return new EmbedBuilder().setColor(0xD4AF37).setTitle("👑 ON KING MUSIC • NOW PLAYING")
    .setDescription(data.current ? "**[" + data.current.title + "](" + data.current.url + ")**\nผู้ขอ: " + data.current.requester : "ไม่มีเพลงกำลังเล่น")
    .setThumbnail(data.current?.thumbnail || null)
    .addFields({ name: "เสียง", value: data.volume + "%", inline: true }, { name: "คิว", value: data.tracks.length + " เพลง", inline: true }, { name: "วนซ้ำ", value: data.loop ? "เปิด" : "ปิด", inline: true })
    .setFooter({ text: "ON KING COMMUNITY • MUSIC" });
}
function buttons() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("okm:pause").setEmoji("⏸️").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("okm:resume").setEmoji("▶️").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("okm:skip").setEmoji("⏭️").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("okm:loop").setEmoji("🔁").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("okm:stop").setEmoji("⏹️").setStyle(ButtonStyle.Danger)
  )];
}
async function announce(guildId) {
  const d = getQueue(guildId);
  if (d.channel) await d.channel.send({ embeds: [embed(d)], components: buttons() }).catch(() => {});
}
async function finish(guildId, client) {
  const entry = players.get(guildId);
  if (entry) { entry.player.removeAllListeners(); entry.player.stop(true); players.delete(guildId); }
  queues.delete(guildId);
  await require("./voice-presence").clearTemporaryVoiceChannel(client, guildId).catch(e => console.error("Music voice restore:", e));
}
async function next(guild, client) {
  const d = getQueue(guild.id);
  const connection = getVoiceConnection(guild.id);
  if (!connection) return finish(guild.id, client);
  const track = d.tracks.shift();
  if (!track) { d.current = null; return finish(guild.id, client); }
  d.current = track;
  try {
    const stream = await play.stream(track.url, { quality: 2 });
    const resource = createAudioResource(stream.stream, { inputType: stream.type, inlineVolume: true });
    resource.volume.setVolume(d.volume / 100);
    const entry = players.get(guild.id);
    entry.resource = resource;
    connection.subscribe(entry.player);
    entry.player.play(resource);
    await announce(guild.id);
  } catch (e) {
    console.error("ON KING MUSIC stream:", e);
    if (d.channel) await d.channel.send("เล่นเพลง " + track.title + " ไม่สำเร็จ ลองเพลงอื่นครับ").catch(() => {});
    d.current = null;
    return next(guild, client);
  }
}
async function setupPlayer(guild, client, channel) {
  let entry = players.get(guild.id);
  if (!entry) {
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    entry = { player, resource: null };
    players.set(guild.id, entry);
    player.on(AudioPlayerStatus.Idle, () => {
      const d = queues.get(guild.id);
      if (!d) return;
      if (d.loop && d.current) d.tracks.unshift(d.current);
      d.current = null;
      next(guild, client).catch(console.error);
    });
    player.on("error", e => { console.error("ON KING MUSIC player:", e); player.stop(true); });
  }
  getQueue(guild.id).channel = channel;
  return entry;
}
async function handleCommand(i, client) {
  const g = i.guild;
  if (!g) { await i.reply({ content: "ใช้ระบบเพลงในเซิร์ฟเวอร์เท่านั้นครับ", ephemeral: true }); return true; }
  const d = getQueue(g.id), name = i.commandName;
  if (name === "play") {
    const member = await g.members.fetch(i.user.id).catch(() => null);
    const vc = member?.voice?.channel;
    if (!vc || !vc.isVoiceBased()) { await i.reply({ content: "กรุณาเข้าห้องเสียงก่อนใช้ /play ครับ", ephemeral: true }); return true; }
    const me = await g.members.fetchMe();
    if (!vc.permissionsFor(me)?.has(["ViewChannel", "Connect", "Speak"])) { await i.reply({ content: "บอทต้องมีสิทธิ์ View Channel, Connect และ Speak ครับ", ephemeral: true }); return true; }
    const query = i.options.getString("query", true);
    await i.deferReply();
    try {
      let t;
      if (play.yt_validate(query) === "video") {
        const info = await play.video_basic_info(query), v = info.video_details;
        t = { title: v.title, url: v.url, thumbnail: v.thumbnails?.[0]?.url, requester: i.user.tag };
      } else {
        const results = await play.search(query, { limit: 1, source: { youtube: "video" } });
        if (!results.length) throw new Error("ไม่พบเพลง");
        const v = results[0];
        t = { title: v.title, url: v.url, thumbnail: v.thumbnails?.[0]?.url, requester: i.user.tag };
      }
      await require("./voice-presence").setTemporaryVoiceChannel(client, g.id, vc.id);
      if (!getVoiceConnection(g.id)) throw new Error("เชื่อมต่อห้องเสียงไม่สำเร็จ");
      await setupPlayer(g, client, i.channel);
      d.tracks.push(t);
      const startNow = !d.current;
      if (startNow) await next(g, client);
      await i.editReply((startNow && d.current ? "กำลังเล่น " : "เพิ่มเข้าคิวแล้ว: ") + t.title);
    } catch (e) { console.error("ON KING MUSIC /play:", e); await i.editReply("เล่นเพลงไม่สำเร็จ: " + e.message).catch(() => {}); }
    return true;
  }
  const entry = players.get(g.id);
  if (name === "pause") { if (entry) entry.player.pause(); await i.reply(entry ? "พักเพลงแล้วครับ" : "ไม่มีเพลงเล่นครับ"); return true; }
  if (name === "resume") { if (entry) entry.player.unpause(); await i.reply(entry ? "เล่นเพลงต่อแล้วครับ" : "ไม่มีเพลงพักไว้ครับ"); return true; }
  if (name === "skip") { if (entry && d.current) { entry.player.stop(true); await i.reply("ข้ามเพลงแล้วครับ"); } else await i.reply({ content: "ไม่มีเพลงให้ข้ามครับ", ephemeral: true }); return true; }
  if (name === "queue") { await i.reply({ embeds: [new EmbedBuilder().setColor(0xD4AF37).setTitle("ON KING MUSIC • QUEUE").setDescription("กำลังเล่น: " + (d.current?.title || "ไม่มี") + "\n" + (d.tracks.map((t,n) => (n+1) + ". " + t.title).join("\n") || "ไม่มีเพลงถัดไป"))], ephemeral: true }); return true; }
  if (name === "volume") { d.volume = i.options.getInteger("level", true); if (entry?.resource?.volume) entry.resource.volume.setVolume(d.volume / 100); await i.reply("ปรับเสียงเป็น " + d.volume + "% แล้วครับ"); return true; }
  if (name === "stopmusic") { await finish(g.id, client); await i.reply("หยุดเพลงและกลับห้องเสียงประจำแล้วครับ"); return true; }
  return false;
}
async function handleInteraction(i, client) {
  if (i.isChatInputCommand() && commands.some(c => c.name === i.commandName)) return handleCommand(i, client);
  if (!i.isButton() || !i.customId.startsWith("okm:")) return false;
  const entry = players.get(i.guildId), d = queues.get(i.guildId);
  if (!entry || !d) { await i.reply({ content: "ไม่มีเพลงกำลังเล่นครับ", ephemeral: true }); return true; }
  const action = i.customId.slice(4);
  if (action === "pause") entry.player.pause();
  else if (action === "resume") entry.player.unpause();
  else if (action === "skip") entry.player.stop(true);
  else if (action === "loop") d.loop = !d.loop;
  else if (action === "stop") await finish(i.guildId, client);
  await i.reply({ content: action === "loop" ? "เล่นซ้ำ" + (d.loop ? "เปิด" : "ปิด") + "แล้วครับ" : "รับคำสั่งแล้วครับ", ephemeral: true });
  return true;
}
module.exports = { commands, handleInteraction };
