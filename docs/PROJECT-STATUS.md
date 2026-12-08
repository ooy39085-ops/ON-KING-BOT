# ON KING BOT — Project Status

Last reviewed: 2026-12-08  
Repository: `ooy39085-ops/ON-KING-BOT`  
Working branch: `feature/onking-security-control-center-20261208`  
Pull request: #21 (draft; not merged)

## Release safety

- Development is isolated on a feature branch. Do not merge, deploy, start, or restart the live Enzonic bot without explicit Owner approval.
- Do not run `node index.js` as part of static validation. The current process starts the Dashboard API and then logs into Discord.
- Preserve existing Supabase data, schema, RLS policies, and all runtime JSON files.
- Main ON KING BOT does not include music playback. Music remains a separate bot project.
- Do not remove Wick until ON KING Security has passed controlled live tests.

## Current implementation

| Area | Current source-level capability |
| --- | --- |
| Discord bot | Sweet Match, CUPID, member snapshot sync, gang role sync, voice presence, Dashboard API |
| ON KING Security | Per-guild anti-spam and suspicious-link checks; deletes detected messages when permissions allow; sends private staff alert and optional member DM; supports all channels except selected exemptions |
| Arthur AI Chat | Per-guild settings, history, quota, Discord channel chat, and authenticated website chat endpoint |
| Arthur Security | Separate report-only link analysis; no deletion, ban, timeout, role changes, or firewall enforcement |
| Admin Logs | Separate private Voice Log and Chat Log; records voice join/move/leave and message edit/delete; Audit Log actor attribution when permission is available |
| CUPID | Four-channel setup exposed through Dashboard; existing marriage/divorce panels and image-card workflow retained |
| Sweet Match | Dashboard setup for text panel and voice category; per-guild configuration retained |
| Voice Presence | Dashboard can select permanent voice channel and control self-mute |
| CUPID Card Studio | Per-guild text, color, avatar position, and text position settings |
| Gang Management | Create gang via existing Supabase RPC, create a no-permission Discord role named after the gang, map it to the existing gang ID, add/remove regular members via existing RPCs, and sync the mapped Discord role |
| Website member linking | Supabase Discord identity can be linked from Profile; protected Bot API syncs it to the configured primary Discord guild |
| Public website content | Homepage reads public announcements, activities, gangs, and approved partners from existing Supabase tables |

## Supabase safety and permissions

- Existing Supabase project: `alfaddeavpefqobspvxt`.
- No schema migration or RLS policy changes were made.
- Owner-approved public read access is limited to `announcements`, `activities`, `gangs`, and `partners`. The existing RLS policies remain the row-level security boundary.
- Do not grant public access to `profiles`, `gang_members`, `discord_members`, or other private/member tables.
- Gang membership uses existing database RPCs; do not replace them with direct browser writes.
- Protected member and gang sync calls use the existing `discord-member-sync` Edge Function and `DISCORD_SYNC_SECRET`. Do not expose this secret or a service-role key to browser code.

## Required Enzonic environment

Keep existing values private and preserve them:

- `DISCORD_BOT_TOKEN`
- `DISCORD_SYNC_SECRET` (must match the Supabase Edge Function secret)
- `SUPABASE_URL` (fallback is the existing ON KING project URL)
- `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`
- `GEMINI_API_KEY` for live Arthur Chat
- `DASHBOARD_ORIGINS` must include `https://onking1510u.netlify.app`
- `PORT` is supplied by the hosting platform
- `ONKING_CUPID_CARD_TEMPLATE_BASE_URL` is optional

Never put Discord bot tokens, sync secrets, Gemini keys, Supabase service-role keys, or Discord OAuth client secrets in Git or browser files.

## Required Netlify environment

- `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`)
- `DISCORD_CLIENT_ID` (public Discord application ID only)
- `ONKING_BOT_API_URL` (HTTPS base URL of the Enzonic Dashboard API; required for member Discord linking and Arthur website chat)
- Optional: `SUPABASE_URL`, `ONKING_SITE_URL`, `DISCORD_REDIRECT_URI`

Netlify runs `node scripts/build-config.js` and generates the ignored `supabase-config.js`. Never set `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_SECRET`, `DISCORD_SYNC_SECRET`, or a Supabase service-role key in this browser configuration.

The Supabase Discord identity provider must be enabled for Profile linking. Add `https://onking1510u.netlify.app/profile.html` to Supabase Auth Redirect URLs. The Discord OAuth application must include the configured Dashboard callback URL.

## Discord permissions and live prerequisites

- **Presence monitor:** the current code intentionally does not enable `GatewayIntentBits.GuildPresences`. The API returns an explicit unavailable status. Enable Presence Intent in Discord Developer Portal first; only then add the code intent and test. Do not add the code intent while the portal setting is disabled.
- **ON KING Security:** the bot needs Manage Messages in monitored channels and View Channel/Send Messages in the private alert channel. The system revalidates alert-channel privacy before deleting.
- **Admin Logs:** log channels must remain private to Owner/Admin and the bot. Grant View Audit Log if actor attribution is required; otherwise logs clearly indicate the actor could not be identified.
- **CUPID:** the bot needs View Channel, Send Messages, and Embed Links in the four configured text channels.
- **Sweet Match:** the bot needs panel send/embed permissions plus View Channel, Manage Channels, and Move Members in the selected voice category.
- **Voice Presence:** the bot needs View Channel and Connect in the selected voice channel.
- **Gang roles:** the bot needs Manage Roles and its highest role must remain above the generated gang roles. Gang roles are created without permissions; Owner/Admin roles are not changed.
- **Discord member linking:** members must link their existing Supabase account to their Discord identity and be present in the configured primary guild.

## Runtime data files — preserve on every update

The following are runtime data/configuration files and must not be overwritten with empty files or committed:

- `on-king-cupid-data.json`
- `sweet-match-config.json`
- `on-king-arthur-data.json`
- `on-king-security-config.json`
- `onking-admin-logs.json`
- `on-king-card-settings.json`

## Static validation and remaining live tests

- GitHub Actions runs `npm run check`; it checks JavaScript syntax and selected module/config isolation smoke tests. It does not log into Discord or change production.
- Website CI checks JavaScript syntax, Netlify config generation, and required dashboard hooks.
- A passing CI run does not prove live Discord permissions, Supabase OAuth linking, Edge Function behavior, Netlify environment variables, or Enzonic routing.
- Before release, complete controlled staging tests for: ordinary-member denial, Owner/Admin access, member Discord linking, gang creation/role mapping/member add-remove in both directions, ON KING Security delete/alert/exemptions, private Admin Logs, CUPID panels, Sweet Match room creation, Voice Presence, card rendering, and Arthur web/Discord chat.
- Keep both PRs in draft until those checks are complete. No production deploy or merge is authorized by this status document.
