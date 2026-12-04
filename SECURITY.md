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

## Reporting

Email the repository owner with `[SECURITY]` in the subject. Do not open
public issues for vulnerabilities. Expect acknowledgement within 72 hours.

## Operator checklist

- Rotate the previously exposed Razorpay **test** key.
- Set strong `ADMIN_*`, `ENTITLEMENT_SECRET`, `CRON_SECRET`, webhook secret.
- Never expose `SUPABASE_SERVICE_KEY` to the browser (server only).
- Keep `ALLOW_TEST_KEYS=false` in production.
- Review `audit_logs` regularly; back up Postgres (Supabase PITR).
