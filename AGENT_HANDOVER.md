# Agent handover — CelebrationCraft 2.0

## Mission
Transform CelebrationCraft into a secure, production-grade celebration
website SaaS (Goal A–L in session goal `goal-01a23fdc`). Working software
over docs; commit + push checkpoints; never fake results.

## Repo / branch / commit
- Repo: https://github.com/Kartik-99999/celebrationcraft
- Branch: `eng/celebrationcraft-2.0-p0-p1`
- Latest verified commit: see `git log --oneline -1` (completion pass;
  232/232 unit + 30/30 Playwright green, CI both jobs green)
- PR: https://github.com/Kartik-99999/celebrationcraft/pulls?q=head%3Aeng%2Fcelebrationcraft-2.0-p0-p1 (do not merge before owner review)
- PR: open from branch → `main` at
  https://github.com/Kartik-99999/celebrationcraft/pull/new/eng/celebrationcraft-2.0-p0-p1

## Completed — completion pass (232/232 unit + 30/30 e2e, CI green)
- **P1 CI:** tracked-files scanner + allowlist, literals removed, tests; run 47322660016 green (both jobs).
- **P2 payments:** pg-authoritative store, ORDER_CONFLICT replay, prod 503 guard, fake-PostgREST concurrency/multi-instance/outage tests.
- **P3 privacy:** revoke-before-flip unpublish, delete erases site+photos, expiry self-cleans, 1h photo URLs, origin isolation test.
- **P4 hardening:** scrypt + legacy path, 4h versioned sessions, L1+L2 rate limits, atomic webhook claims, CSP/host audit.
- **P5 business:** atomic coupon claims (expiry/limits), custom workflow doc, fabricated links + stale stats removed, 28×6 persona sweep.
- **P6 browser:** 15 Playwright specs × desktop/mobile with route mocks + CI e2e job; fixed real 390px overflow.

## Completed earlier (all tested, 171/171 `npm test` green)
- **P0 security:** env admin auth + sessions, XSS escaping everywhere,
  sandboxed previews, CSP/HSTS/CORS-allowlist, rate limits, card inputs
  removed, CSV defence, generic errors, timing-safe HMAC, test/prod split.
- **P0 payments:** server catalogue + coupons, Razorpay create/verify (with
  fetch reconciliation), webhooks, idempotency, UNIQUE(payment_id), free-claim
  ₹0 path, failure/cancel events, refund revoke, entitlement paid-gate.
  Simulated success fully removed.
- **P1 templates:** registry + shared engine v2, JSON photos, all-28 render
  tests, race/storage/fake-URL fixes, orphan cataloged, ₹199 tier removed.
- **P2 persistence:** 12-table Supabase schema + RLS + seed, dual-write
  mirror, paid photo uploads (magic-byte checked).
- **P3 publishing:** `/site/<id>` gateway, OG tags, expiry, unpublish/delete,
  regenerate, QR, signed photos, storage-origin isolation; generator wired.
- **P3 delivery:** queue/worker/status/consent, Twilio→Meta→mock sender,
  backoff, opt-out, dedupe, honest test-mode labelling.
- **P4 admin:** `admin-data` API (summary/orders/deliveries/sites/audit/health,
  search/filter/pagination), live mode + Demo badge, paid-only revenue,
  fake rating removed.
- **P5/P6:** a11y baseline CSS on all pages; CI (tests/syntax/vercel/secrets);
  lockfile; `crypto` stub dep removed. Measured: 28 renders ≈ 17 ms.
- **P7:** README/ARCHITECTURE/SECURITY/CHANGELOG/CONTRIBUTING/DEPLOYMENT/ENV.

## Partially done / remaining
- **Live-credentials run:** nothing has run against real Razorpay/Supabase/
  WhatsApp (no keys in this environment). First deploy must do the §5
  verify checklist in `docs/DEPLOYMENT.md`.
- **Custom-domain per site:** deferred (sites on storage origin via `/site/<id>`).
- **Playwright/browser tests:** API + render coverage only; add journey test
  when staging exists.
- **Coupon usage limits/expiry:** schema has columns; enforcement not wired.
- **t1-luxury body copy:** still age-21 prose (decorative; hero/count parameterized).
- **Ratings:** no rating system; dashboard shows "—".
- **Licence:** none assigned — recommend proprietary or MIT to owner (their call).

## Architecture decisions
- Incremental over Next.js rewrite (see ARCHITECTURE.md).
- Zero-dep server (only `razorpay` SDK); Supabase via REST; file/Upstash
  payment gate with Postgres dual-write.
- Deny-by-default RLS; service key server-only; honest 501s everywhere.

## Tests run
- `npm test`: 171/171 pass (security 24+, payments 21+, templates 99,
  database 11, publish 11, admin 5). `node --check` clean on all API/test/
  engine files. Secret scan clean (placeholders only).

## Config still needed (owner)
Razorpay keys + webhook secret (+ rotate exposed test key), Supabase URL +
service key + buckets, admin vars, WhatsApp provider or `WHATSAPP_MOCK=true`,
`ENTITLEMENT_SECRET`, `CRON_SECRET`, `PUBLIC_BASE_URL`, `ALLOWED_ORIGINS`.

## Installed agents/skills
None installed: this environment exposes no agent-definition registry or
skill installer (verified via tool inventory — no install/pack mechanism),
so no GitHub agent packs were downloaded (also avoiding unreviewed
third-party code per policy). Used the built-in workflow runner
(9 children: scout, 4 audits, synthesis, 3 implementers) for P0/P1, then
direct specialist workflows (security, DB, backend, QA, browser, DevOps,
review checklists) for P2–P8. No agent usage is fabricated.

## Next steps (exact)
1. `git pull`, `npm ci`, `npm test` on the branch.
2. Provision staging: Supabase + Vercel + test Razorpay keys + `WHATSAPP_MOCK=true`.
3. Run DEPLOYMENT.md §5 end-to-end; fix fallout; add Playwright journey test.
4. Enforce coupon limits/expiry; add ratings or remove the card.
5. Merge PR → `main`; tag `v2.0.0`; rotate test Razorpay key.

## Continuation prompt
"Continue CelebrationCraft 2.0 on branch `eng/celebrationcraft-2.0-p0-p1`
(see AGENT_HANDOVER.md). Goal: staging deployment + live-credentials
verification per docs/DEPLOYMENT.md §5, then Playwright journey tests,
coupon-limit enforcement, and merge to main. Keep 171+ tests green, never
commit secrets, checkpoint each milestone."
