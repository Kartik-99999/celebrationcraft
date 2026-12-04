# CelebrationCraft 2.0

Personalised celebration websites — pick one of 28 templates, customise it,
pay securely via Razorpay, and get a real public link (`/site/<id>`) plus
WhatsApp delivery.

**Status (branch `eng/celebrationcraft-2.0-p0-p1`):** security overhaul,
server-authoritative payments, template engine, Postgres persistence,
publishing, delivery queue, live admin dashboard, coupon limits, storage
revocation, and mocked browser tests implemented and tested (232/232 unit
+ 30/30 Playwright passing, CI green). Live operation needs: Razorpay keys,
Supabase project, WhatsApp provider (or mock mode), admin env vars. See
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## How it works

```
customize → checkout (Razorpay) → verify → generator → publish → /site/<id> → WhatsApp
```

- **Frontend:** static pages (`index`, `customize`, `checkout`, `generator`,
  `admin`, `app`) + shared `assets/template-engine.js` (schema v2).
- **Backend:** Vercel serverless functions in `api/` (zero-dep Node 18+).
- **Data:** Supabase Postgres (`supabase/schema.sql`, 12 tables) with
  Upstash/file fallback for the payment gate; Supabase Storage for photos
  (private) and published sites (public, separate origin).

## Quick start

```bash
npm install
cp .env.example .env   # fill in: Razorpay, Supabase, admin, WhatsApp
npm test               # 171 tests, no external services needed
npx vercel dev         # local run
```

Apply the DB schema: `supabase db push` (or run `supabase/schema.sql` then
`supabase/seed.sql` in the SQL editor), and create `photos` (private) and
`sites` (public) storage buckets.

## Pricing

₹100 standard template · ₹500 custom design. Coupons are validated
server-side (`CELEBRATE50`, `WELCOME100`, `FIRST21`).

## Docs

- [ARCHITECTURE.md](ARCHITECTURE.md) — system design + decisions
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Vercel/Supabase/Razorpay/WhatsApp setup
- [docs/ENV.md](docs/ENV.md) — environment variable reference
- [SECURITY.md](SECURITY.md) — threat model + reporting
- [CONTRIBUTING.md](CONTRIBUTING.md) — dev workflow
- [CHANGELOG.md](CHANGELOG.md) — what changed
- [AGENT_HANDOVER.md](AGENT_HANDOVER.md) — continuation state for the next agent

## Known limitations

- No live-credentials run yet (payments, WhatsApp, Supabase all need keys).
- Custom-design orders are team-fulfilled, not self-published.
- QR codes use the api.qrserver.com image service.
- No custom domains per site yet; sites live on the storage origin behind `/site/<id>`.
- No automated browser (Playwright) tests yet — API/render coverage only.
