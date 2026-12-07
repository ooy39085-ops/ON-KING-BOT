# ON KING BOT

Discord bot for ON KING COMMUNITY.

## Project safety
- Work on feature branches first; do not overwrite the default branch without review.
- Keep the bot offline during development. Do not run `node index.js`, Hostrix Start/Restart, or any command that triggers Discord login unless the project owner explicitly approves bringing the bot online.
- Never commit Discord tokens, Supabase secrets, sync secrets, or OAuth client secrets. Configure private credentials only in the hosting provider's environment variables.
- Preserve existing JSON data files and Supabase schema/policies. Do not rebuild or reset the database as part of bot work.
- The core ON KING Bot does not include the music player; music is intended to run as a separate bot.

## Current source layout
| File | Purpose |
| --- | --- |
| `index.js` | Main Discord bot, slash commands, Sweet Match, CUPID, member snapshot sync, gang-role sync, voice presence, and Dashboard API startup |
| `dashboard-api.js` | Authenticated HTTP API for website Owner/Admin controls, Discord guild selection, presence status, online monitor, Voice Presence, Admin Logs, security config, Arthur config, messages, and connectivity checks |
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
Set credentials as environment variables in Enzonic/Hostrix; never put their values in Git:

- `DISCORD_BOT_TOKEN`
- `DISCORD_SYNC_SECRET` (must match the secret configured for the Supabase `discord-member-sync` Edge Function)
- `SUPABASE_URL` (the source has the existing ON KING project URL as a fallback)
- `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`
- `GEMINI_API_KEY` (required for live Arthur Chat responses)
- `GEMINI_MODEL` (optional; source default applies)
- `DASHBOARD_ORIGINS` (comma-separated exact website origins; include `https://onking1510u.netlify.app`)
- `PORT` (provided by the hosting platform; Dashboard API listens on this port)
- `ONKING_CUPID_CARD_TEMPLATE_BASE_URL` (optional; defaults to `https://onking1510u.netlify.app/assets/cupid`)

Never put `DISCORD_BOT_TOKEN`, `DISCORD_SYNC_SECRET`, `GEMINI_API_KEY`, or a Supabase secret/service-role key into website environment variables or browser code.

## Discord intents and presence monitor
- The current bot source enables Guilds, GuildMembers, GuildVoiceStates, GuildMessages, and MessageContent.
- Real member Online/Idle/DND counts require the privileged Presence Intent to be enabled in Discord Developer Portal and `GatewayIntentBits.GuildPresences` to be added to the bot source.
- Until both are enabled and live-tested, `GET /api/guild-presences` reports the feature as unavailable. Do not display placeholder or estimated online counts as live data.
- Enabling a privileged intent is a production bot setting change and must be coordinated with the Owner before deployment.

## API integration and authorization
- Website Owner/Admin routes validate the Supabase access token and the existing `user_roles` table.
- Discord management routes additionally validate the signed-in user's linked Discord identity and Discord guild permissions. Card Studio is restricted to the actual Discord guild owner.
- `/api/security/config` controls ON KING Security. Its configured alert channel must be private; selected exempt channels are excluded from scanning.
- `/api/arthur-security/*` is report-only and separate from ON KING Security enforcement.
- `/api/arthur-ai/config` stores Arthur Chat settings per Discord guild.
- `/api/system/connection-check` performs read-only Supabase Auth and Data API health checks.
- Gang membership sync is invoked when Discord roles change and when a member leaves. The Edge Function remains the authority for mapping Discord roles to existing gang memberships; Owner/Admin roles are not overwritten by gang sync.

The Dashboard API runs in the same Node process as the Discord bot in the current implementation. Static checks do not prove live Discord, Supabase, OAuth, permission, or Edge Function integration. Those require controlled runtime tests after the Owner approves starting the bot.

## CUPID Card Studio
- The website editor calls `GET /api/card-guilds`, `GET /api/card-settings`, and `POST /api/card-settings`.
- The API validates the Supabase user, checks that the Discord identity is linked to that same account, and verifies the Discord API's `owner === true` value for the selected guild.
- Per-guild card settings are stored in `on-king-card-settings.json`. Preserve this runtime file on every Hostrix update and keep it out of Git.
- The editor is served by the website page `guild-cards.html`; the API CORS allowlist must include the exact website origin.
- Static checks do not prove Discord OAuth token persistence, actual owner authorization, image generation, or live Discord delivery.
- The website package includes the approved card artwork at `assets/cupid/on-king-couple-card.png` and `assets/cupid/on-king-divorce-card.png`. Deploy those files before testing the renderer, or set the template base URL to the deployed site's matching `assets/cupid` directory.
