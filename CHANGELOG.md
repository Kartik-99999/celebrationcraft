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
- `npm test` (171 tests), GitHub Actions CI, `package-lock.json`, removed `crypto` stub dep, a11y baseline, full docs.
