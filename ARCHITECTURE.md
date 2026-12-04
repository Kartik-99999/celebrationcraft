# Architecture

## Decision: incremental, not a rewrite

The backend was 3 small serverless functions and the 6-page static frontend
worked. A Next.js rewrite would risk the payment flow for little gain, so
CelebrationCraft 2.0 keeps **static HTML + `@vercel/node` functions** and
adds server authority, persistence, and publishing behind the same routes.

## Components

```
Browser pages (/, /customize, /checkout, /generator, /admin)
  │  shared: assets/template-engine.js (v2), assets/a11y.css
  ▼
api/_lib.js      validation, CORS allowlist, rate limits, admin sessions,
                 price/coupon authority, tokens, CSV/HTML escaping
api/_orders.js   payment-gate store: Upstash → file (dual-writes Postgres)
api/_db.js       Supabase REST: tables, audit, storage upload/sign
api/_sites.js    server render (same engine), OG tags, paid gate
api/_wa.js       Twilio → Meta → mock → manual wa.me sender
api/create-order, verify-payment, razorpay-webhook, claim-free-order,
    payment-event, order-status   (payment lifecycle)
api/upload-photo, publish-site, site, photo, unpublish-site, delete-site
api/delivery-queue, delivery-run, delivery-status, consent, send-whatsapp
api/admin-login, admin-verify, admin-data
  ▼
Supabase Postgres (12 tables, deny-by-default RLS) + Storage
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

## Data model

See `supabase/schema.sql`: customers, admin_users, templates, coupons,
orders, payments, refunds, photos, sites, deliveries, audit_logs,
app_settings. `supabase/seed.sql` mirrors the template registry + coupons.
