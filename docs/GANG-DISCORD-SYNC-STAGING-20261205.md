# ON KING Gang ↔ Discord Role Sync — Staging Notes

Updated: 2026-12-05

## Implemented in this working branch

- `POST /api/gangs/role`: Owner/Admin provisions or renames the Discord role for a website gang. The mapping is stored through the secret-protected Edge Function using one `site_settings` key per guild/gang pair to avoid read-modify-write collisions.
- `GET/POST /api/gangs/default-guild`: Owner/Admin selects the Discord server used by the gang integration.
- `POST /api/gangs/link-discord`: verifies the Supabase user's linked Discord identity using a Discord OAuth access token, verifies membership in the configured guild, then writes `discord_members.linked_user_id`.
- `POST /api/gangs/member-role`: verifies the actor is Owner/Admin or leader/deputy of the target gang, verifies the already-committed website membership state, resolves the linked Discord member, then adds/removes the mapped role.
- Edge action `sync_gang_member`: when Discord member roles change, maps the role IDs back to `gang_members`. It only creates/removes ordinary `member` rows; existing `leader` and `deputy` rows are never demoted or deleted by Discord role changes.
- Website-side calls are staged in the companion website ZIP. Discord sync failures do not roll back a successful website membership operation.

## Data and authorization rules

- `gangs` and `gang_members` remain the website source of truth.
- Discord identity is linked by verified Discord user ID, never by username or display name.
- Discord role mappings are stored in existing `site_settings` keys:
  - `discord_gang_default_guild`
  - `discord_gang_role:<guild_id>:<gang_id>`
- No new tables, columns, SQL migrations, RLS policies, or Owner/Admin role changes are required.
- Bot token, service key and `DISCORD_SYNC_SECRET` are server-only. The Edge Function keeps `verify_jwt=false` and validates `x-onking-sync-secret` itself, matching the existing function's authentication model.

## Staging prerequisites

1. Configure the same `DISCORD_SYNC_SECRET` on the Bot process and the Edge Function.
2. Configure `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_URL` on the Bot API.
3. Deploy the updated `discord-member-sync` Edge Function and Bot API together.
4. Give the Bot `Manage Roles`; keep the Bot's highest role above the generated gang roles.
5. Owner/Admin selects the default Discord guild in `admin/bot.html`.
6. Each member links Discord from their website profile and belongs to the selected guild.

## Required tests before production

- Create a test gang and confirm one role is created with the exact gang name.
- Confirm the leader receives the role only when their Discord identity is linked.
- Add a linked member on the website; confirm the role is added.
- Remove a linked ordinary member on the website; confirm the role is removed.
- Add a mapped role in Discord; confirm an ordinary `gang_members` row is created.
- Remove a mapped role in Discord; confirm only an ordinary membership row is removed.
- Confirm a leader/deputy membership remains unchanged when its Discord role is removed.
- Confirm unlinked Discord members are skipped safely.
- Confirm API/Discord failure leaves the website's successful membership change intact and reports a pending sync.
- Confirm an unauthorized member cannot call the member-role endpoint for another gang.

## Known staging limitations

- Renaming a gang from the website is not yet wired to an edit form; the API will update an existing mapped Discord role when called with the new gang name.
- Deleting a website gang does not automatically delete its Discord role. This is intentionally withheld to prevent deleting roles that may have unrelated uses.
- The website GitHub develop branch is not the authoritative full site source. Use the companion ZIP for the matching website patch until its source tree is reconciled.
- This branch is a draft and has not been deployed or merged into main.
