# Deployment

## 1. Supabase project

1. Create project → SQL editor → run `supabase/schema.sql`, then `supabase/seed.sql`.
2. Storage → create buckets: `photos` (**private**), `sites` (**public**).
3. Copy: project URL → `SUPABASE_URL`, `service_role` key → `SUPABASE_SERVICE_KEY`
   (server only — never `NEXT_PUBLIC_*`, never in HTML/JS).

## 2. Vercel project

1. Import the repo. Framework preset: **Other**. Node 22 (`engines` pinned;
   deploys install with `npm ci --omit=dev` — the Vercel CLI itself runs via
   pinned `npx vercel@68.6.0`, not from repo dependencies).
2. Set all env vars from [ENV.md](ENV.md) (Production + Preview as needed).
3. Deploy. Add a Cron Job (Pro) or external scheduler:
   `POST https://<app>/api/delivery-run` with
   `Authorization: Bearer <CRON_SECRET>` every 5 minutes.

## 3. Razorpay

1. Dashboard → Settings → API Keys → set `RAZORPAY_KEY_ID` (+ live key in prod)
   and `RAZORPAY_KEY_SECRET`.
2. Settings → Webhooks → add `https://<app>/api/razorpay-webhook`, subscribe
   `payment.captured`, `payment.failed`, `refund.processed`; copy secret →
   `RAZORPAY_WEBHOOK_SECRET`.
3. **Rotate** the old test publishable key committed in early git history (pre-2.0 `checkout.html`) — it must not remain active.
4. Keep `ALLOW_TEST_KEYS=false` in production.

## 4. WhatsApp (pick one)

- **Twilio:** `TWILIO_ACCOUNT_SID/AUTH_TOKEN/WHATSAPP_FROM` (WhatsApp-enabled sender).
- **Meta Cloud:** `META_WA_TOKEN`, `META_PHONE_NUMBER_ID` (verified template recommended for prod marketing text).
- **Neither yet:** set `WHATSAPP_MOCK=true` (staging) — sends are recorded as
  `provider=mock` and UIs label them test-mode; manual wa.me share always works.

## 5. Verify

- `npm test` green; open `/admin` → badge reads **● Live database**.
- Test order (₹100, test keys) → pay → publish → open `/site/<id>` on another device.
- Check `audit_logs` + `deliveries` rows; run delivery cron once and confirm status.

## Backups

Supabase → Database → Backups (PITR on paid plans). Storage versioning via
Supabase dashboard. `audit_logs` is append-only by convention (no delete API).
