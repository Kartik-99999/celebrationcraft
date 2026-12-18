# Environment variables

All server-only unless noted. See `.env.example` for placeholders.

| Variable | Required for | Notes |
|---|---|---|
| `RAZORPAY_KEY_ID` | payments | `rzp_test_*` Preview only, `rzp_live_*` Production; separate Vercel scopes (test also supported locally) |
| `RAZORPAY_KEY_SECRET` | payments | never in browser |
| `RAZORPAY_WEBHOOK_SECRET` | webhooks | raw-body HMAC |
| `ENTITLEMENT_SECRET` | paid tokens | ≥32 chars; falls back to key secret (don't rely on it) |
| `ALLOW_TEST_KEYS` | legacy production-like override | Keep unset/`false` in Production; not needed for Vercel Preview and cannot enable live keys there |
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | durable order store and distributed rate limits | explicit writable pair takes precedence over Vercel KV aliases |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` | alternative Redis REST credentials | use the writable pair from the Vercel integration; no partial pair mixing or read-only token fallback |
| `ORDERS_FILE` | local dev | default `/tmp/cc_data/orders.json` |
| `SUPABASE_URL` | DB + storage | enables Postgres mirror, photos, publish, delivery, admin-live |
| `SUPABASE_SERVICE_KEY` | DB + storage | **server only** |
| `PUBLIC_BASE_URL` | links | defaults to request host |
| `CRON_SECRET` | delivery worker | ≥16 chars bearer |
| `WHATSAPP_MOCK` | staging | `true` = record mock sends (labelled) |
| `TWILIO_ACCOUNT_SID/AUTH_TOKEN/WHATSAPP_FROM` | Twilio WA | all three or provider skipped |
| `META_WA_TOKEN/META_PHONE_NUMBER_ID` | Meta WA | both or provider skipped |
| `ADMIN_USERNAME/PASSWORD_HASH/SESSION_SECRET` | /admin | scrypt `scrypt$N$r$p$salt$key` (legacy sha256 hex accepted during migration — replace it); secret ≥32 chars |
| `ADMIN_TOKEN_VERSION` | /admin | integer, default 1; bump to revoke all sessions |
| `ALLOWED_ORIGINS` | CORS | comma list, no `*` |

Generate secrets: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
Password hash: `node -e "console.log(require('crypto').createHash('sha256').update('PW','utf8').digest('hex'))"`.
