# Security

## Threat model (addressed)

| Threat | Mitigation |
|---|---|
| Forged payment success | Mandatory HMAC verify + Razorpay fetch reconciliation; paid-gate on server store |
| Price tampering | Server catalogue + coupon tables; client amount rejected on mismatch |
| Replay / double-spend | UNIQUE(payment_id), idempotency keys, webhook event dedupe |
| Stolen admin creds in source | Env-based auth, HMAC sessions, no creds in repo |
| Stored XSS via order fields | Context-aware escaping everywhere; sandboxed preview iframes |
| WA endpoint abuse | Admin auth, rate limits, server-side message template |
| CSV injection | Formula-prefix neutralisation + quoting |
| Info disclosure | Generic error payloads; secret-free health endpoint |
| Test keys in prod | `assertKeyEnv()` fails closed |
| Fast admin password hash | scrypt (`N=16384,r=8,p=1`); legacy sha256 accepted only as migration path |
| Session theft (long-lived) | 4h absolute TTL + `ADMIN_TOKEN_VERSION` instant revocation |
| Per-instance rate-limit bypass | L1 in-memory + L2 distributed Upstash INCR quota |
| Concurrent webhook redelivery | Atomic event claim (`claimEvent`); UNIQUE payment claims |
| Non-durable prod store | All payment endpoints 503 when prod lacks Postgres/Upstash |

## Reviewed boundaries (P4 audit)

- **Authorisation:** every privileged route gates on `requireAdmin`
  (admin/send/health) or paid-entitlement + store agreement (upload, publish,
  manage, delivery). Tokens alone never suffice — refunds revoke by store state.
- **CSP compatibility:** app CSP allows Razorpay (`script-src`, `frame-src`,
  `connect-src`), cdnjs (GSAP), Google Fonts, `https:` images (QR service,
  photo redirects). Sandboxed preview iframes inherit it; templates only use
  allowlisted hosts. Published sites carry no CSP — origin isolation on the
  storage domain is the control (documented, accepted).
- **Cache/URL lifetimes:** `/site` redirects cache 5 min; photo signed URLs
  1h and re-gated per hit; unpublish/delete/expire remove bytes (P3).

## Reporting

Email the repository owner with `[SECURITY]` in the subject. Do not open
public issues for vulnerabilities. Expect acknowledgement within 72 hours.

## Operator checklist

- Rotate the previously exposed Razorpay **test** key.
- Set strong `ADMIN_*`, `ENTITLEMENT_SECRET`, `CRON_SECRET`, webhook secret.
- Never expose `SUPABASE_SERVICE_KEY` to the browser (server only).
- Keep `ALLOW_TEST_KEYS=false` in production.
- Review `audit_logs` regularly; back up Postgres (Supabase PITR).
