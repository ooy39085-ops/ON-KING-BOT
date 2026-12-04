# ON KING Music — Lavalink setup

The bot-side player now uses Lavalink v4. Lavalink is a separate audio server; it is not started by the Node.js bot process.

## Required Lavalink node

- Lavalink v4 reachable from the Enzonic bot container.
- Java 17 or newer on the machine running Lavalink.
- Install the current Lavalink YouTube source plugin. The official plugin documentation currently shows the Maven coordinate `dev.lavalink.youtube:youtube-plugin`; disable Lavalink's built-in YouTube source when using this plugin.
- For Spotify links, install the LavaSrc plugin and configure its Spotify integration on the Lavalink server. Spotify links resolve track metadata and playback through a supported audio source; this is not direct Spotify audio streaming.
- Configure the Spotify credentials required by the selected LavaSrc setup on the Lavalink server. Never put those credentials in this repository.

Official references:
- https://lavalink.dev/getting-started/
- https://github.com/lavalink-devs/youtube-source#plugin
- https://github.com/topi314/LavaSrc

## Enzonic environment variables

Set these in the bot server's Environment / Startup settings:

| Variable | Value |
| --- | --- |
| `LAVALINK_HOST` | Lavalink hostname or IP only (no protocol) |
| `LAVALINK_PORT` | Lavalink port, commonly `2333` |
| `LAVALINK_PASSWORD` | The exact Lavalink server password |
| `LAVALINK_SECURE` | `true` when the node uses TLS/WSS, otherwise `false` |
| `LAVALINK_ID` | Optional node label; defaults to `onking-main` |

Do not share the password in chat or commit it to GitHub.

## Supported commands

- `/play` — search by title or paste a YouTube / Spotify track or playlist URL
- `/pause`, `/resume`, `/skip`, `/queue`, `/volume`, `/stopmusic`
- YouTube and Spotify playlists are added to the queue (up to 300 tracks per request to protect host resources).

## Important status

The bot code can start without Lavalink settings, but music commands will report that the node is not configured until all connection variables are supplied and the Lavalink node is online. Playback has not been verified on Enzonic yet.
