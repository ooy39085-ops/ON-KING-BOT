# ON KING COMMUNITY — Unified Integration Plan

## Working rules
- Work only on `work/onking-community-integration-20261205` until reviewed.
- Keep the bot offline during development. Never start `index.js` or restart Hostrix as part of static work.
- Do not merge to `main`, deploy the website, or deploy Supabase Edge Functions until the release checklist is complete.
- Preserve all existing JSON runtime data: Cupid relationships, Sweet Match settings/state, voice-presence settings, music favorites/statistics, and card settings.
- Preserve the existing Supabase project, Auth identities, tables, RLS, policies, grants, functions, and Owner/Admin permissions. Prefer existing tables/RPCs and additive changes only when strictly necessary.

## Current verified architecture
- Website source-of-record for the current UI is the owner-provided `ON-KING-WEBSITE-TEST-CLOUDFLARE-2026-11-24(1).zip`; the GitHub `develop` branch is a smaller skeleton and must not overwrite the ZIP source.
- Bot integration base is the music-enabled branch `feature/onking-music-player-20261203`; its project-status document was stale and has been aligned with the actual music module on this working branch.
- Existing Supabase structures already include `profiles`, `user_roles`, `gangs`, `gang_members`, `discord_members`, and `site_settings`.
- `discord_members.linked_user_id` already exists. The active `discord-member-sync` Edge Function currently syncs Discord member snapshots but does not establish the website-account link.
- Existing gang RPCs already support gang creation, adding/removing members, leadership, deputy/member roles, public gang lists, and public profile gang labels.
- The current Dashboard API has no gang-role endpoints yet.

## Gang role synchronization contract
1. Website `gangs` and `gang_members` remain the canonical records for gang identity and internal gang positions.
2. Creating a gang in the website creates (or reuses) one Discord role named after that gang in the selected configured guild.
3. Persist the mapping `guild_id + gang_id -> discord_role_id` in the existing staff-managed `site_settings` JSON setting, accessed only through the secret-protected Edge Function. Do not put bot tokens or service keys in the browser.
4. A website membership add/remove calls the authenticated Bot API after the existing Supabase RPC succeeds. If Discord is unavailable, retain the website change and report the role sync as pending/retryable; never roll back the database membership because Discord is offline.
5. Discord role changes may add/remove regular `member` membership for a linked website account. Do not let Discord role events promote/demote a website Owner/Admin or change gang `leader`/`deputy` positions.
6. On every sync, use stable IDs, idempotent upserts/deletes, loop prevention, rate limits, and audit logs. A Discord member leaving the guild must not delete their website account or profile.
7. If the Discord account is not linked to a website account, do not guess identity from username. Mark the operation as unlinked and let the member link accounts.

## Dashboard scope
- Keep existing bot status, guild list, channels, presence, and announcement controls.
- Add gang role creation/reconciliation, membership role sync, and sync status.
- Keep the music module, YouTube/Spotify handling, playlists, queue, favorites, lyrics, statistics, and voice-channel song status. Do not add a vote system.
- Keep Sweet Match, Cupid, persistent voice presence, and owner-only card editing.
- Add other modules only after their actual bot-side APIs exist; do not show controls that do not perform a real action.

## Release gates
- Static syntax checks and automated CI pass.
- Review every changed file and confirm no secrets are included.
- Test with a non-production Discord test guild and test Supabase account.
- Verify Owner, Admin, gang leader/deputy, ordinary member, unlinked account, and missing-bot-permission cases.
- Verify role create/rename/add/remove, Discord-to-website sync, retry behavior, and no sync loops.
- Back up all runtime JSON files before deployment.
- Obtain explicit owner approval before any live bot start/restart, Edge Function deployment, or production website deployment.
