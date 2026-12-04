# e2e — mocked-provider browser tests (Playwright)

Run: `npm run test:e2e` (installs nothing extra locally beyond
`npm install` + `npx playwright install chromium`).

## What these prove

Real Chromium drives the real pages through the full journey with
**route-mocked** backends: template select → personalise → photo upload →
checkout → verified payment → generation → preview → publish/unpublish/
delete, admin login (accept + reject), invalid-payment rejection, mobile
layout, and accessibility baselines.

## MOCKED vs LIVE — read this before trusting a green run

| Layer | These tests | Still needs live verification |
|---|---|---|
| Browser + page JS | REAL | — |
| `/api/*` responses | MOCKED route fixtures | staging run against Vercel |
| Razorpay modal | MOCKED auto-approve | Razorpay test keys |
| Supabase/Postgres | MOCKED (unit-level fakes in `tests/`) | `docs/DEPLOYMENT.md` §5 |
| WhatsApp providers | MOCKED (`provider=mock`) | Twilio/Meta sandbox |

A green e2e run proves the frontend behaves correctly **given** the
documented API contracts — it does not prove the providers work.
