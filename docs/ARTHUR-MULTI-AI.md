# ARTHUR Multi-AI — Free-only Architecture

## Goals
- Keep the existing ON KING BOT, Arthur channel selection, nickname, queue, daily server cap, and Security/administration systems intact.
- Give each Discord member a private conversation history.
- Route chat across multiple free models and carry the same transcript between providers.
- Never call a paid model or use Gemini billing as a fallback.
- Keep image generation/editing disabled until a Cloudflare Workers Free account is explicitly confirmed.

## Request flow
1. Discord message enters the existing Arthur channel.
2. Arthur applies the existing cooldown, queue, and server request cap.
3. Arthur loads only that Discord member's transcript from on-king-arthur-memory/<userId>.json.
4. Free router tries OpenRouter openrouter/free, which selects among currently available free variants.
5. If OpenRouter is unavailable, Arthur may try Cloudflare Workers AI Gemma 4 only when ARTHUR_CLOUDFLARE_FREE_PLAN_CONFIRMED=YES and account credentials are present.
6. On success, the same user/assistant transcript is saved and the answer is returned as ARTHUR.
7. If all free providers fail or hit quota, Arthur stops and reports temporary unavailability. There is no paid fallback.

## Image flow
- /imagine and /imagine-edit use only @cf/black-forest-labs/flux-2-klein-4b.
- The image adapter requires Cloudflare account ID, API token, and explicit Workers Free confirmation.
- When not configured, Arthur returns the agreed trial-period notice without making an external request.
- Limits are 3 image jobs per member and 30 per server per Thailand calendar day; actual provider quota may be lower.
- The source image is resized to a maximum 512x512 before editing and is not retained after the request.

## Memory and privacy
- Memory is isolated by Discord user ID and stored in separate runtime JSON files.
- Chat prompts are sent to the selected external AI provider for inference. The OpenRouter free router can select different model publishers; members should not send passwords, API keys, government IDs, financial details, or other sensitive personal information. Clearing local memory does not erase provider-side request logs.
- A member can clear their own transcript by typing ล้างความจำ in the configured Arthur channel.
- No member can read another member's history through Discord commands.
- Keep runtime memory files out of Git and preserve them during host updates.
- This implementation uses the existing Hostrix persistent project directory and does not alter Supabase schema or RLS policies.

## Free-only enforcement
- OpenRouter requests use only openrouter/free, never a paid model slug.
- Cloudflare provider calls are disabled by default and require an explicit Workers Free confirmation.
- The image model is fixed to Cloudflare-hosted FLUX.2 Klein 4B; no Gemini Image API fallback exists.
- If the account is on Workers Paid or its plan is unknown, do not set the confirmation flag.
- Free tiers and model availability can change. A provider returning 429/403/503 causes Arthur to stop or use an enabled free fallback, never to purchase credits or switch to a paid model.

## Host environment
Required for chat:
- OPENROUTER_API_KEY

Optional free fallback and image generation:
- CLOUDFLARE_ACCOUNT_ID
- CLOUDFLARE_API_TOKEN
- ARTHUR_CLOUDFLARE_FREE_PLAN_CONFIRMED=YES only after confirming Workers Free plan.

No API secrets belong in Git. Do not start the Discord bot during static development.
