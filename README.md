# ON KING BOT

Discord bot for ON KING COMMUNITY.

## Project safety
- Work on feature branches first; do not overwrite the default branch without review.
- Keep the bot offline during development. Do not run `node index.js`, Enzonic Start/Restart, or any command that triggers Discord login unless the project owner explicitly approves bringing the bot online.
- Never commit Discord tokens, Supabase secrets, sync secrets, or OAuth client secrets. Configure private credentials only in the hosting provider's environment variables.
- Preserve existing JSON data files and Supabase schema/policies. Do not rebuild or reset the database as part of bot work.
- The core ON KING Bot does not include the music player; music is intended to run as a separate bot.

## Current source layout
| File | Purpose |
| --- | --- |
| `index.js` | Main Discord bot, slash commands, Sweet Match, CUPID, member snapshot sync, gang-role sync, voice presence, and Dashboard API startup |
| `dashboard-api.js` | Authenticated HTTP API for website Owner/Admin controls, Discord guild selection, online monitor, Voice Presence, CUPID, Sweet Match, Admin Logs, ON KING Security, Arthur web chat/config, gang-role mapping/member sync, card settings, messages, and connectivity checks |
| `admin-logs.js` | Per-guild private Voice Log and Chat Log routing, including join/leave/move, message delete/edit, and Discord Audit Log actor lookup |
| `onking-security.js` | Per-guild anti-spam/link moderation, deletes violating messages when permissions allow, and sends private staff alerts |
| `arthur-ai.js` | Member-facing Arthur Chat with per-guild channel, history, nickname, and quota isolation |
| `arthur-security.js` | Separate report-only Arthur Security checks; does not delete, punish, change roles, or modify guild settings |
| `cupid.js` | ON KING CUPID marriage/divorce requests, confirmation buttons, countdowns, image cards, and history |
| `card-renderer.js` | Generates customizable PNG Couple/Divorce cards with Discord avatars using `sharp` |
| `voice-presence.js` | Persistent voice-channel presence helpers |
| `package.json` | Node 20+ project metadata and static validation script |

## Static validation
Requires Node.js 20 or later:

```sh
npm run check
```

This runs syntax checks for the bot modules and smoke checks for CUPID exports and Arthur per-guild configuration isolation. It does not start the Discord bot or log in to Discord.

## Host environment variables
Set credentials as environment variables in Enzonic; never put their values in Git:

- `DISCORD_BOT_TOKEN`
- `DISCORD_SYNC_SECRET` (must match the secret configured for the Supabase `discord-member-sync` Edge Function)
- `SUPABASE_URL` (the source has the existing ON KING project URL as a fallback)
- `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`
- `GEMINI_API_KEY` (required for live Arthur Chat responses)
- `GEMINI_MODEL` (optional; source default applies)
- `DASHBOARD_ORIGINS` (comma-separated exact custom website origins; the API also allows HTTPS Netlify Deploy Preview hostnames matching `deploy-preview-<number>--onkofficial1510.netlify.app`. Remove any retired `onking1510u.netlify.app` entry from this environment variable.)
- `PORT` (provided by the hosting platform; Dashboard API listens on this port)
- `ONKING_CUPID_CARD_TEMPLATE_BASE_URL` (optional legacy template fallback; if unset, CUPID uses the uploaded per-guild image or its built-in SVG fallback)

Never put `DISCORD_BOT_TOKEN`, `DISCORD_SYNC_SECRET`, `GEMINI_API_KEY`, or a Supabase secret/service-role key into website environment variables or browser code.

## Discord intents and presence monitor
- The current bot source requests Guilds, GuildMembers, GuildPresences, GuildVoiceStates, GuildMessages, and MessageContent.
- Real member Online/Idle/DND counts also require the privileged Presence Intent to be enabled in Discord Developer Portal. The source intent alone does not grant portal approval.
- If the portal intent is disabled or the gateway does not provide presence data, `GET /api/guild-presences` reports the feature as unavailable. Do not display placeholder or estimated online counts as live data.
- Confirm the Developer Portal setting and live counts during the approved runtime test before calling the monitor production-ready.

## API integration and authorization
- Website Owner/Admin routes validate the Supabase access token and the existing `user_roles` table.
- The main Bot Dashboard routes validate the website Owner/Admin session. Discord OAuth management endpoints additionally verify the linked Discord identity and the selected guild permissions. Member linking validates the user's linked Discord identity.
- `/api/security/config` controls ON KING Security. The bot deliberately does not inspect or moderate messages until a private alert channel is configured; this fail-closed behavior prevents silent deletion without staff notification. Selected exempt channels are excluded from scanning. The bot needs Manage Messages in monitored channels and Send Messages in the private alert channel.
- `/api/arthur-security/*` is report-only and separate from ON KING Security enforcement.
- `/api/arthur-ai/config` stores Arthur Chat settings per Discord guild; `/api/arthur-ai/chat` serves the authenticated website chat page.
- `/api/cupid/config`, `/api/sweet-match/config`, and `/api/voice-presence/config` manage their settings per guild.
- `/api/admin-logs/config` configures separate private voice and chat logs. Grant the bot View Audit Log if staff need actor attribution.
- `/api/system/connection-check` performs read-only Supabase Auth and Data API health checks.
- Gang-role mapping uses the protected Supabase Edge Function and creates Discord roles with no special permissions. The website's existing gang RPCs manage membership rows; the Bot API then adds/removes only the mapped gang role. Owner/Admin Discord roles are never modified.
- Set the primary Discord guild in Bot Dashboard. Members can link their existing Supabase account to Discord from the profile page; this requires the Supabase Discord identity provider to be enabled and the profile redirect URL to be allowed.
- CUPID Card Studio settings are restricted to the actual Discord guild owner (`owner === true`) for the selected guild, verified through the linked Discord OAuth identity. Website Owner/Admin status alone does not grant card-edit access. Settings include card text, colors, avatar positions, and text positions; the runtime file is `on-king-card-settings.json`.

The Dashboard API runs in the same Node process as the Discord bot in the current implementation. Static checks do not prove live Discord, Supabase, OAuth, permission, or Edge Function integration. Those require controlled runtime tests after the Owner approves starting the bot.

## CUPID Card Studio
- The unified Bot Dashboard calls `GET /api/card-settings` and `POST /api/card-settings`.
- The API validates the linked Discord OAuth identity and confirms the user is the actual owner of the selected Discord guild; website Owner/Admin status alone is insufficient. It does not change Discord Owner/Admin roles.
- Per-guild card settings are stored in `on-king-card-settings.json`. Preserve this runtime file on every Enzonic update and keep it out of Git.
- The editor is served by the website page `guild-cards.html`; the API CORS allowlist must include the exact website origin.
- Static checks do not prove Discord OAuth token persistence, actual owner authorization, image generation, or live Discord delivery.
- The website package includes the approved card artwork at `assets/cupid/on-king-couple-card.png` and `assets/cupid/on-king-divorce-card.png`. Deploy those files before testing the renderer, or set the template base URL to the deployed site's matching `assets/cupid` directory.
