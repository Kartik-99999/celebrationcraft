# Changelog

## 2.0.0 (unreleased, `eng/celebrationcraft-2.0-p0-p1`)

### Security
- Removed hardcoded admin creds; env-based login + HMAC sessions + `requireAdmin` on all privileged endpoints.
- Removed card PAN/CVV inputs and fake UPI verify; Razorpay modal only.
- Escaped all interpolated output; sandboxed preview iframes; CSP/HSTS/nosniff headers; allowlist CORS.
- Rate limits on every API; generic error payloads; CSV formula defence.
- Timing-safe HMAC everywhere; test/prod key separation (fail closed).

### Payments
- Server-authoritative catalogue + coupons (fixed frontend-only discounts).
- Razorpay order create, mandatory verify with amount/currency/status reconciliation, raw-body webhooks (capture/fail/refund).
- Idempotency keys, UNIQUE(payment_id), webhook dedupe, free-claim path for ₹0 totals, failure/cancel events, test/prod split.
- Removed all simulated success (`VERIFIED`, `ORD+Date.now`, fake app.html pay).

### Templates
- Central `templates/registry.json` + shared `assets/template-engine.js` (v2).
- Fixed base64 comma-split (JSON serialisation), missing vars, Gen-B photo injection, Gen-C placeholders, hardcoded roast, async race, storage-loss silence, fake URLs, orphan Tokyo Neon, stale app catalog, ₹199 phantom tier.
- 28/28 render tests (zero leftovers, comma-safe photos, inert XSS).

### Backend
- Supabase schema (12 tables, RLS) + seed; dual-write order mirror; photo upload with magic-byte checks.
- Real publishing (`/site/<id>`, OG tags, expiry, unpublish/delete, signed photos, separate-origin isolation).
- WhatsApp queue + worker (backoff, opt-out, dedupe, mock labelling) + consent API.
- Admin dashboard on live data with Demo/Live badge; paid-only revenue; no fake ratings.

### DevOps/docs
- `npm test` (232 tests), GitHub Actions CI (unit + Playwright e2e jobs, both
  green), `package-lock.json`, removed `crypto` stub dep, a11y baseline, full docs.

## 2.0.0-rc.2 — completion pass (same branch)

- CI repair: tracked-files secret scanner + documented allowlist, historical
  credential literals removed, scanner regression tests.
- Postgres-authoritative payments: ORDER_CONFLICT replay, prod 503 without a
  durable store, migration-002 (response/history + webhook_events).
- True revocation: bytes deleted on unpublish/delete/expire + photo erasure
  (migration-003 adds `expired` status).
- scrypt admin passwords, 4h sessions + version revocation, distributed L1+L2
  rate limits, atomic webhook event claims.
- Atomic coupon claims (migration-004), custom-design workflow doc, fabricated
  share links removed, 28×6 persona template sweep, metrics-ban tests.
- Playwright suite (15 specs × desktop/mobile, mocked providers) + e2e CI job;
  fixed 390px customize overflow found by e2e.

## 2.0.0-rc.3 — release gate (same branch)

- Dependencies: `npm audit` fully clean (prod 0 vulns throughout; 21–36
  dev-only Vercel-CLI advisories eliminated by moving the CLI out of the
  dependency tree to pinned `npx vercel@68.6.0`). CI now gates
  `npm audit --omit=dev` at high+.
- Deploy validation: real `@vercel/node` bundles 20/20 API entrypoints;
  Node pinned to 22.x; `npm ci --omit=dev` install; committed route/build
  regression check (`scripts/check-routes.js`, CI-enforced).
- Worker rate limit added; handover + architecture docs reconciled.
