# EARNFLOW — Beginner-Friendly Setup, Supabase, Telegram & Deployment Guide

## 1. Architecture Overview
- **Frontend & Telegram Mini App**: React + TypeScript + Tailwind CSS (`src/`). Works natively inside Telegram Android/iOS via `telegram-web-app.js` and on desktop browsers.
- **Backend Verification Server**: Express (`server.ts`) handling Telegram `initData` HMAC-SHA256 verification, Adsun/CPA callbacks, replay protection, rate limiting, and Paystack/Manual payout routing.
- **Live Cloud Persistence (AI Studio)**: Firebase Authentication + Firestore with hardened Eight-Pillar `firestore.rules`.
- **Supabase Production Kit**: Complete PostgreSQL SQL migration (`supabase/migrations/001_initial_schema.sql`), RLS policies, atomic ledger functions, and Deno Edge Functions (`supabase/functions/`).
- **Telegram Bot**: `bot/earnflow-bot.ts` and `/api/telegram/webhook`.

---

## 2. How to Connect Telegram (Step-by-Step)
1. Open Telegram and message **@BotFather**.
2. Send `/newbot`, choose a display name (e.g., `EarnFlow`), and a username ending in `bot` (e.g., `EarnFlowRewardsBot`).
3. Copy the **HTTP API Token** BotFather gives you and paste it into your environment secrets as `TELEGRAM_BOT_TOKEN`.
4. Send `/newapp` (or `/mybots` -> Bot Settings -> Menu Button -> Configure Mini App) to @BotFather and enter your deployed HTTPS URL (`APP_URL`).
5. Run the webhook registration command once your URL is live:
   ```bash
   curl -X POST "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url":"https://<YOUR_DOMAIN>/api/telegram/webhook","secret_token":"<YOUR_WEBHOOK_SECRET>"}'
   ```

---

## 3. How to Connect Supabase PostgreSQL & Edge Functions
1. Create a free project at **supabase.com**.
2. Open **SQL Editor** in your Supabase Dashboard, copy the entire contents of `supabase/migrations/001_initial_schema.sql`, and click **Run**.
3. Install the Supabase CLI and deploy the Edge Functions:
   ```bash
   npx supabase login
   npx supabase link --project-ref <YOUR_PROJECT_REF>
   npx supabase secrets set TELEGRAM_BOT_TOKEN=<TOKEN> ADSUN_WEBHOOK_SECRET=<SECRET>
   npx supabase functions deploy telegram-auth
   npx supabase functions deploy ad-callback
   npx supabase functions deploy cpa-postback
   npx supabase functions deploy withdraw-request
   ```
4. Never expose `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN`, `ADSUN_API_SECRET`, or `PAYSTACK_SECRET_KEY` in frontend `VITE_*` variables.

---

## 4. Deploying First (Zero Variables Required)
1. **Zero environment variables are required to deploy.** All core features (Firebase persistence, Telegram Sandbox mode, Adsun & AdsGram Sandbox mode, and Wallet ledger) run automatically out-of-the-box.
2. Deploy directly via AI Studio Publish, Cloud Run, Railway, Render, or push to GitHub and import into **vercel.com**.
3. Once your live URL is deployed, you can optionally add Telegram, AdsGram, Adsun, Paystack, or Supabase secrets later when activating live third-party traffic.

---

## 5. Running Automated Tests & Local Development
```bash
npm install
npm test        # Runs automated unit & security tests (tests/earnflow.test.ts)
npm run lint    # Runs TypeScript typechecking
npm run build   # Builds production bundle
npm run dev     # Starts local full-stack server on port 3000
```

---

## 6. AdsGram Telegram Bot Reward URL Integration

### Reward URL to Enter in AdsGram Publisher Dashboard (Bot Ad Block)
- **Express Backend URL:**
  `https://<YOUR-DOMAIN>/api/adsgram/reward?userid=[userid]`
- **Supabase Edge Function Alternative** (after deploying `supabase/migrations/002_adsgram_bot_rewards.sql` and `supabase/functions/adsgram-reward`):
  `https://<PROJECT_REF>.supabase.co/functions/v1/adsgram-reward?userid=[userid]`

### Optional Credentials (Add Later After Deployment When Activating Live Ads)
- `ADSGRAM_TOKEN`: Bot API token generated in your AdsGram Publisher Dashboard.
- `ADSGRAM_BLOCK_ID`: Numeric Bot Ad Block ID **without** the `bot-` prefix (the adapter automatically strips `bot-` if accidentally included).
- `ADSGRAM_REWARD_SECRET` / `ADSGRAM_ALLOWED_IPS` / `ADSGRAM_USER_ID_PARAM` / `ADSGRAM_CLAIM_ID_PARAM`: Optional callback hardening overrides.

### Items to Confirm with AdsGram Support Before Production Activation
1. Exact query macro name sent by AdsGram Bot Reward URL (e.g., `[userid]` -> `userid`, `tgid`, or `telegramId`).
2. Whether AdsGram passes a unique per-completion claim ID parameter (e.g., `claim_id` or `record_id`) in Bot Reward URL callbacks.
3. Static outbound IP addresses or custom verification headers used by AdsGram Bot callbacks (never invent undocumented headers).

