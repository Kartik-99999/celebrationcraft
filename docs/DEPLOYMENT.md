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

The four build entries are intentionally explicit. The checkout/order/admin/delivery routes are allowlisted in `api/_gateway.js` and receive unchanged methods and bodies. The webhook, photo endpoint, and published site entrypoint remain dedicated. When adding an endpoint, update both the gateway allowlist and the Vercel route, or add a dedicated entry only if required. Keep `node scripts/check-routes.js` green; do not restore the broad `api/**/*.js` build glob.

### Payment testing without Supabase

Connect a dedicated Preview Upstash Redis database using the Vercel integration (`KV_REST_API_URL` and `KV_REST_API_TOKEN`), or set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` as a complete Preview-only pair. Explicit writable Upstash credentials win if both pairs are set. Do not use a read-only token, a partial pair, or Production's Redis database. Preview must use Razorpay Test Mode keys.

With only Redis, test order creation, server-verified sandbox payment, and the browser-generated HTML preview/download. Supabase is still required for hosted photo and site publishing, the database-backed admin dashboard, and the WhatsApp queue (including its mock records). Do not expect a hosted link or delivery from Redis-only checkout.

## 3. Razorpay

1. Dashboard → Settings → API Keys → set `RAZORPAY_KEY_ID` (+ live key in prod)
   and `RAZORPAY_KEY_SECRET`.
2. Settings → Webhooks → add `https://<app>/api/razorpay-webhook`, subscribe
   `payment.captured`, `payment.failed`, `refund.processed`; copy secret →
   `RAZORPAY_WEBHOOK_SECRET`.
3. **Rotate** the old test publishable key committed in early git history (pre-2.0 `checkout.html`) — it must not remain active.
4. In Vercel, scope **test keys to Preview** and **live keys to Production**; do not share the values across environments. Preview rejects live keys even if `NODE_ENV=production`, and does not need `ALLOW_TEST_KEYS`. Keep `ALLOW_TEST_KEYS=false` in production.

## 4. WhatsApp (pick one)

- **Twilio:** `TWILIO_ACCOUNT_SID/AUTH_TOKEN/WHATSAPP_FROM` (WhatsApp-enabled sender).
- **Meta Cloud:** `META_WA_TOKEN`, `META_PHONE_NUMBER_ID` (verified template recommended for prod marketing text).
- **Neither yet:** set `WHATSAPP_MOCK=true` (staging) — sends are recorded as
  `provider=mock` and UIs label them test-mode; manual wa.me share always works.

## 5. Verify before release

- Run `npm test` and `npm run test:e2e`. The browser tests mock providers and do not prove Vercel serves the new deployment.
- On the Vercel deployment, verify the Git commit SHA and ensure exactly four Node entries are listed under Functions: `api/_gateway.js`, `api/photo.js`, `api/razorpay-webhook.js`, and `api/site.js`. A green GitHub test run is not proof of deployment; check the Vercel check and the production alias separately. If Vercel reports a rate limit, wait for it to clear before redeploying, then verify the alias points to the new deployment.
- From a permitted client, run `curl -i https://<deployment-host>/api/create-order`. Expect **405 Method Not Allowed** from the function on this non-mutating GET. A Vercel 404 means the route did not reach the function; inspect the project root, Functions, rewrite configuration and alias before testing payments.
- Use a separate staging deployment with **Razorpay Test Mode**, isolated storage/database, and `WHATSAPP_MOCK=true`. Preview requires a durable shared order store (use an isolated staging Supabase project or separate Upstash Redis); the file fallback stays disabled on Vercel. Do not send WhatsApp delivery unless mock mode is configured. Confirm the Test Mode badge inside Razorpay before submitting the synthetic payment; do not use a real UPI ID or phone. Keep `ALLOW_TEST_KEYS=false` in production.
- On staging, test order (₹100) → Razorpay Test Mode verification → download/preview → publish → open `/site/<id>` independently → verify mock delivery. Check `audit_logs` and `deliveries` against the test order; revoke the synthetic public link after testing.
- Before taking real payments, publish approved privacy, refund and terms pages and a verified customer support channel. Do not reinstate placeholder links or an unapproved refund promise.

## Backups

Supabase → Database → Backups (PITR on paid plans). Storage versioning via
Supabase dashboard. `audit_logs` is append-only by convention (no delete API).


### Preview checkout and downloads

Preview rejects live Razorpay keys. With Preview-scoped Redis and test keys,
the supported end-to-end flow is order creation, simulated capture, durable
verification and HTML download. If confirmation is pending, retry the same
verification rather than starting another payment. The HTML includes uploaded
photos and works offline; optional animations fall back without the CDN.

The generator only offers hosted publishing and delivery when the paid status
response reports those services configured. Redis-only Preview needs no Supabase.
When hosted publishing is configured, the share route checks expiry without
caching the redirect. A previously issued direct public storage URL is not
guaranteed to expire at the same instant; do not offer a strict private-expiry
promise until legacy files are migrated to private, separately hosted storage.
Preview cannot send real WhatsApp messages; explicit mock mode wins over
provider configuration. Live payments, UPI and hosted delivery need separate
provider-backed staging verification before commercial rollout.
