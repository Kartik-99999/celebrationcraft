# Architecture

## Decision: incremental, not a rewrite

The backend was 3 small serverless functions and the 6-page static frontend
worked. A Next.js rewrite would risk the payment flow for little gain, so
CelebrationCraft 2.0 keeps **static HTML + `@vercel/node` functions** and
adds server authority, persistence, and publishing behind the same routes.

## Components

```
Browser pages (/, /customize, /checkout, /generator, /admin, /app)
  │  shared: assets/template-engine.js (v2), assets/a11y.css
  ▼
api/_lib.js      validation, CORS allowlist, L1+L2 rate limits, scrypt admin
                 auth + versioned sessions, price/coupon authority, tokens,
                 CSV/HTML escaping
api/_orders.js   payment-gate store: Postgres → Upstash → file (dev only);
                 prod 503s without a durable backend (requireDurableStore)
api/_db.js       Supabase REST: pg payment CRUD/claims, coupon RPC, tables,
                 audit, storage upload/sign/remove
api/_sites.js    server render (same engine), OG tags, paid gate
api/_wa.js       Twilio → Meta → mock → manual wa.me sender (never guesses links)
api/create-order, verify-payment, razorpay-webhook, claim-free-order,
    payment-event, order-status   (payment lifecycle; ORDER_CONFLICT replay)
api/upload-photo, publish-site, site, photo, unpublish-site, delete-site
    (revoke-bytes-first; delete erases photos; expiry self-cleans)
api/delivery-queue, delivery-run, delivery-status, consent, send-whatsapp
api/admin-login, admin-verify, admin-data
  ▼
Supabase Postgres (13 tables, deny-by-default RLS, claim_coupon RPC) + Storage
Razorpay (orders + checkout.js + webhooks) · Twilio/Meta (WhatsApp)
```

## Key invariants

1. **Browser never mints rights.** Paid state = server store `status==='paid'`
   + verified signature + Razorpay reconciliation. Entitlement tokens are
   HMAC-signed and re-checked against the store (refunds revoke).
2. **Server is the price authority.** Client sends template + coupon; the
   server computes the total and rejects mismatches.
3. **Generated content is isolated.** Published HTML lives on the storage
   origin; `/site/<id>` only redirects after status/expiry checks. Previews
   are sandboxed iframes.
4. **Honest states.** 501 when unconfigured, `sent_test_mode` for mock sends,
   "Demo data" badge when the dashboard has no DB. No fake URLs, no fake
   success toasts.
5. **Zero-dep server.** Only `razorpay` SDK + Node builtins; Supabase via
   `fetch` REST. Fewer deps, smaller supply chain.
6. **Fail closed in production.** Payment endpoints 503 without Postgres or
   Upstash; publishing/delivery/admin-data 501 without Supabase; prod
   refuses test Razorpay keys.
7. **Revoke bytes, then flip status.** Unpublish/delete/expire remove stored
   objects first and abort loudly when storage is unreachable.
8. **Constraints decide races.** Idempotency keys, payment ids, webhook
   events, and coupon uses are claimed through UNIQUE/atomic primitives —
   never check-then-act.

## Data model

See `supabase/schema.sql` (fresh installs) + `migration-002…005.sql`
(existing DBs): customers, admin_users, templates, coupons, orders,
payments, refunds, photos, sites, deliveries, audit_logs, app_settings,
webhook_events, and the `claim_coupon()` RPC. `supabase/seed.sql` mirrors
the template registry + coupons.

## Verification

- `npm test` — 234 unit/API/schema tests, zero external services.
- `npm run test:e2e` — 15 Playwright specs × desktop/mobile with mocked
  `/api/*` routes (see `e2e/README.md` for the MOCKED-vs-LIVE contract).
- `bash scripts/secret-scan.sh` — tracked-files secret scan + allowlist.
- `node scripts/check-routes.js` — vercel.json route/build regression check.
- CI runs all of the above plus `npm audit --omit=dev` (high+ gate).
