// api/_lib.js — shared server-side security helpers (zero deps, Node 18+).
// Used by all /api/* functions: validation, rate limits, auth, pricing.
'use strict';

const crypto = require('crypto');

// ── Catalog: server is the price authority ──────────────────────────────
// 28 shipped templates (see /templates/*.html). Standard = Rs 100.
const TEMPLATE_FILES = new Set([
  't-artdeco-achievement.html', 't-aurora-birthday.html', 't-bollywood-birthday.html',
  't-botanical-farewell.html', 't-celestial-baby.html', 't-cyberpunk-farewell.html',
  't-dark-wedding.html', 't-diwali-festival.html', 't-gamer-graduation.html',
  't-hinglish-roast.html', 't-jazz-anniversary.html', 't-lofi-birthday.html',
  't-space-birthday.html', 't1-luxury-birthday.html', 't1-roast-birthday.html',
  't10-bollywood.html', 't11-space-odyssey.html', 't12-jazz-anniversary.html',
  't13-hinglish-roast.html', 't2-golden-anniversary.html', 't2-tokyo-neon.html',
  't3-graduation-glory.html', 't4-dark-wedding.html', 't5-farewell-vibes.html',
  't6-baby-shower.html', 't7-diwali.html', 't8-achievement.html', 't9-aurora-birthday.html',
]);
const STANDARD_PRICE = 100; // Rs
const CUSTOM_PRICE = 500;   // Rs — fully custom build
const MIN_CHARGE = 100;     // Rs — Razorpay minimum we support

const COUPONS = {
  CELEBRATE50: { type: 'percent', value: 50, max: 200 },
  WELCOME100:  { type: 'flat', value: 100 },
  FIRST21:     { type: 'flat', value: 21 },
};

function basePriceFor(templateFile) {
  if (templateFile === 'custom' || templateFile === 'custom-build.html') return CUSTOM_PRICE;
  if (templateFile && TEMPLATE_FILES.has(templateFile)) return STANDARD_PRICE;
  return null; // unknown template
}

function discountFor(code, base) {
  if (!code) return { code: '', discount: 0 };
  const c = COUPONS[String(code).trim().toUpperCase()];
  if (!c) return { error: 'Invalid coupon code' };
  let disc = c.type === 'percent'
    ? Math.min(Math.round((base * c.value) / 100), c.max || 9999)
    : Math.min(c.value, base);
  return { code: String(code).trim().toUpperCase(), discount: disc };
}

// ── Input validation ────────────────────────────────────────────────────
const MAX_STR = 500;
function isStr(v, max = MAX_STR) {
  return typeof v === 'string' && v.length <= max;
}
function isDigits(v, min, max) {
  return typeof v === 'string' && new RegExp(`^\\d{${min},${max}}$`).test(v);
}
function isEmail(v) {
  return typeof v === 'string' && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}
function isHex(v, len) {
  return typeof v === 'string' && new RegExp(`^[0-9a-f]{${len}}$`).test(v);
}
function isRzpId(v, prefix) {
  // Razorpay ids: order_*, pay_* — alphanumerics, min length guard
  return typeof v === 'string' && v.length >= 8 && v.length <= 64 &&
    new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(v);
}

// ── CORS: same-origin + configured allowlist (never "*") ────────────────
function allowedOrigin(req) {
  const allow = (process.env.ALLOWED_ORIGINS || 'https://celebrationcraft.in,https://www.celebrationcraft.in')
    .split(',').map(s => s.trim()).filter(Boolean);
  const origin = req.headers && req.headers.origin;
  if (origin && allow.includes(origin)) return origin;
  return allow[0]; // default; browser enforces exact match
}
function setCors(res, req, methods) {
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin(req));
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', methods || 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// ── Generic error responses (never leak internals in prod) ──────────────
function fail(res, status, publicMessage) {
  return res.status(status).json({ error: publicMessage });
}
function serverError(res, err, publicMessage) {
  console.error('[api]', publicMessage, err && err.message ? err.message : err);
  return res.status(500).json({ error: publicMessage || 'Something went wrong. Please try again.' });
}

// ── Rate limiting: L1 in-memory + L2 distributed (Upstash) ────────────
// Keyed per endpoint + client IP. L1 always runs (fast, per-instance).
// When writable Redis REST credentials are configured, L2 enforces the same budget GLOBALLY via an
// atomic INCR on a fixed-window key, so N serverless instances share one
// quota instead of N× the budget. L2 outage degrades to L1-only (logged);
// L1 still bounds per-instance abuse. Returns {ok} / sends 429.
const _buckets = new Map();
function rateLimit(key, maxHits, windowMs) {
  const now = Date.now();
  let b = _buckets.get(key);
  if (!b || now >= b.reset) {
    b = { count: 0, reset: now + windowMs };
    _buckets.set(key, b);
  }
  b.count += 1;
  // Opportunistic cleanup to bound memory
  if (_buckets.size > 5000) {
    for (const [k, v] of _buckets) { if (now >= v.reset) _buckets.delete(k); }
  }
  if (b.count > maxHits) {
    return { ok: false, retryAfter: Math.ceil((b.reset - now) / 1000) };
  }
  return { ok: true };
}
// Use only complete writable pairs. Vercel integrations can provide
// KV_REST_API_* instead of UPSTASH_REDIS_REST_*; never cross the pairs or
// accept the integration's KV_REST_API_READ_ONLY_TOKEN for stateful calls.
function redisRestConfig(env = process.env) {
  const pair = (url, token) => {
    const base = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
    return base && typeof token === 'string' && token.trim()
      ? { url: base, token: token.trim() }
      : null;
  };
  return pair(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN)
    || pair(env.KV_REST_API_URL, env.KV_REST_API_TOKEN);
}
async function rateLimitGlobal(key, maxHits, windowMs) {
  const cfg = redisRestConfig();
  if (!cfg) return { ok: true, distributed: false };
  const windowIdx = Math.floor(Date.now() / windowMs);
  const rkey = `cc:rl:${key}:${windowIdx}`;
  const ttlSec = Math.max(1, Math.ceil((windowMs * 2) / 1000));
  const headers = { Authorization: `Bearer ${cfg.token}` };
  const n = await fetch(`${cfg.url}/INCR/${encodeURIComponent(rkey)}`, { headers }).then((r) => {
    if (!r.ok) throw new Error(`upstash incr ${r.status}`);
    return r.json();
  }).then((j) => Number(j.result));
  // Best-effort expiry so keys self-clean (failure here never fails the request).
  fetch(`${cfg.url}/EXPIRE/${encodeURIComponent(rkey)}/${ttlSec}`, { headers }).catch(() => {});
  if (n > maxHits) {
    const resetIn = windowMs - (Date.now() % windowMs);
    return { ok: false, retryAfter: Math.ceil(resetIn / 1000), distributed: true };
  }
  return { ok: true, distributed: true };
}
function clientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim().slice(0, 64);
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}
async function enforceRateLimit(req, res, endpoint, maxHits, windowMs) {
  const key = `${endpoint}:${clientIp(req)}`;
  const l1 = rateLimit(key, maxHits, windowMs);
  if (!l1.ok) {
    res.setHeader('Retry-After', String(l1.retryAfter));
    fail(res, 429, 'Too many requests. Please try again shortly.');
    return false;
  }
  try {
    const l2 = await rateLimitGlobal(key, maxHits, windowMs);
    if (!l2.ok) {
      res.setHeader('Retry-After', String(l2.retryAfter));
      fail(res, 429, 'Too many requests. Please try again shortly.');
      return false;
    }
  } catch (err) {
    console.error('[ratelimit] L2 unavailable, L1-only:', err && err.message ? err.message : err);
  }
  return true;
}

// ── Admin auth: env-based credentials + HMAC-signed session tokens ──────
// Env: ADMIN_USERNAME, ADMIN_PASSWORD_HASH (scrypt format below),
//      ADMIN_SESSION_SECRET (long random string, >=32 chars),
//      ADMIN_TOKEN_VERSION (optional integer; bump to revoke all sessions).
function adminConfigured() {
  return Boolean(
    process.env.ADMIN_USERNAME &&
    process.env.ADMIN_PASSWORD_HASH &&
    process.env.ADMIN_SESSION_SECRET && process.env.ADMIN_SESSION_SECRET.length >= 32
  );
}
function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}
// scrypt password hashing (Node builtin, memory-hard). Stored format:
//   scrypt$N$r$p$saltHex$keyHex   (e.g. scrypt$16384$8$1$<32hex>$<128hex>)
// Legacy plain sha256 hex is still ACCEPTED for one migration window but
// must be replaced (see docs/ENV.md); new deployments must use scrypt.
const SCRYPT_DEFAULTS = { N: 16384, r: 8, p: 1, keyLen: 64 };
function hashPasswordScrypt(password, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(String(password), Buffer.from(salt, 'hex'),
    SCRYPT_DEFAULTS.keyLen, { N: SCRYPT_DEFAULTS.N, r: SCRYPT_DEFAULTS.r, p: SCRYPT_DEFAULTS.p });
  return `scrypt$${SCRYPT_DEFAULTS.N}$${SCRYPT_DEFAULTS.r}$${SCRYPT_DEFAULTS.p}$${salt}$${key.toString('hex')}`;
}
function verifyPasswordHash(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 6) return false;
    const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
    if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || N > 1048576) return false;
    if (!/^[0-9a-f]+$/.test(parts[4]) || !/^[0-9a-f]+$/.test(parts[5])) return false;
    let derived;
    try {
      derived = crypto.scryptSync(String(password), Buffer.from(parts[4], 'hex'),
        Buffer.from(parts[5], 'hex').length, { N, r, p });
    } catch (_) {
      return false;
    }
    const expected = Buffer.from(parts[5], 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }
  // Legacy migration path: raw sha256 hex (fast hash; replace with scrypt).
  if (/^[0-9a-f]{64}$/.test(stored)) {
    return timingSafeEq(sha256Hex(password), stored);
  }
  return false;
}
function timingSafeEq(a, b) {
  const ab = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}
function verifyAdminCredentials(user, pass) {
  if (!adminConfigured()) return false;
  if (typeof user !== 'string' || typeof pass !== 'string') return false;
  if (!timingSafeEq(user, process.env.ADMIN_USERNAME)) return false;
  return verifyPasswordHash(pass, process.env.ADMIN_PASSWORD_HASH);
}
// True when the configured hash still uses the legacy fast-hash format.
function adminHashNeedsUpgrade() {
  const h = String(process.env.ADMIN_PASSWORD_HASH || '');
  return /^[0-9a-f]{64}$/.test(h);
}
function b64uEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64uDecode(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64');
}
const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4h idle-absolute cap
function adminTokenVersion() {
  const v = Number(process.env.ADMIN_TOKEN_VERSION || '1');
  return Number.isInteger(v) && v > 0 ? v : 1;
}
function mintAdminToken() {
  const payload = JSON.stringify({
    sub: 'admin', iat: Date.now(), exp: Date.now() + ADMIN_SESSION_TTL_MS,
    tv: adminTokenVersion(),
  });
  const p = b64uEncode(payload);
  const sig = b64uEncode(crypto.createHmac('sha256', process.env.ADMIN_SESSION_SECRET).update(p).digest());
  return `${p}.${sig}`;
}
function verifyAdminToken(token) {
  try {
    if (typeof token !== 'string' || !token.includes('.')) return false;
    const [p, sig] = token.split('.');
    if (!p || !sig) return false;
    const expect = b64uEncode(crypto.createHmac('sha256', process.env.ADMIN_SESSION_SECRET).update(p).digest());
    if (!timingSafeEq(sig, expect)) return false;
    const payload = JSON.parse(b64uDecode(p).toString('utf8'));
    if (payload.sub !== 'admin') return false;
    if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return false;
    // Version check: bump ADMIN_TOKEN_VERSION to revoke every live session
    // (e.g. after a suspected secret leak). Legacy tokens without tv verify
    // only while the version is still 1.
    const tv = payload.tv === undefined ? 1 : payload.tv;
    if (tv !== adminTokenVersion()) return false;
    return true;
  } catch (_) {
    return false;
  }
}
function bearerToken(req) {
  const h = req.headers && req.headers.authorization;
  if (typeof h === 'string' && h.startsWith('Bearer ')) return h.slice(7).trim();
  return '';
}
// Express/Vercel guard: returns true when authorized, else sends 401/503.
function requireAdmin(req, res) {
  if (!adminConfigured()) {
    fail(res, 503, 'Admin access is not configured.');
    return false;
  }
  if (!verifyAdminToken(bearerToken(req))) {
    fail(res, 401, 'Unauthorized.');
    return false;
  }
  return true;
}

// ── Payment replay dedupe (per-instance best-effort; DB is authoritative) ─
const _seenPayments = new Set();
function claimPaymentId(paymentId) {
  if (_seenPayments.has(paymentId)) return false;
  _seenPayments.add(paymentId);
  if (_seenPayments.size > 10000) _seenPayments.clear();
  return true;
}

// ── Test / prod separation ──────────────────────────────────────────────
// Razorpay key ids are prefixed: rzp_test_* vs rzp_live_*. Production must
// never run on test keys (test payments are not real money).
function keyMode(keyId) {
  const k = String(keyId || '');
  if (k.startsWith('rzp_test_')) return 'test';
  if (k.startsWith('rzp_live_')) return 'live';
  return 'unknown';
}
function activeKeyMode() {
  return keyMode(process.env.RAZORPAY_KEY_ID);
}
// Fail closed: missing key, or test key in production. Returns {ok, mode, error}.
function assertKeyEnv() {
  const mode = activeKeyMode();
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    return { ok: false, mode, error: 'Payments are not configured.' };
  }
  // Vercel builds run with NODE_ENV=production in Preview too. Use the
  // deployment target first and never allow real payments from a Preview.
  const vercelEnv = process.env.VERCEL_ENV;
  if (vercelEnv === 'preview') {
    if (mode !== 'test') return { ok: false, mode, error: 'Payments are not configured.' };
    return { ok: true, mode };
  }
  const prod = vercelEnv === 'production' || process.env.NODE_ENV === 'production';
  if (prod && mode === 'test' && process.env.ALLOW_TEST_KEYS !== 'true') {
    return { ok: false, mode, error: 'Payments are not configured.' };
  }
  if (mode === 'unknown') {
    return { ok: false, mode, error: 'Payments are not configured.' };
  }
  return { ok: true, mode };
}

// ── Razorpay webhook verification (HMAC-SHA256 over the RAW body) ───────
function verifyWebhookSignature(rawBody, signatureHex) {
  try {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret || typeof signatureHex !== 'string') return false;
    if (!/^[0-9a-f]{64}$/.test(signatureHex)) return false;
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
    const provided = Buffer.from(signatureHex, 'hex');
    return provided.length === expected.length && crypto.timingSafeEqual(expected, provided);
  } catch (_) {
    return false;
  }
}

// ── Signed server tokens (free-claim + paid entitlement) ────────────────
// HMAC-signed so the server (not the browser) mints paid rights. The browser
// only holds them; generator.html re-validates via /api/order-status.
function tokenSecret() {
  return process.env.ENTITLEMENT_SECRET || process.env.RAZORPAY_KEY_SECRET || '';
}
function signToken(kind, payload, ttlMs) {
  const body = { kind, ...payload, exp: Date.now() + (ttlMs || 24 * 60 * 60 * 1000) };
  const p = b64uEncode(JSON.stringify(body));
  const sig = b64uEncode(crypto.createHmac('sha256', tokenSecret()).update(p).digest());
  return `${p}.${sig}`;
}
function verifyToken(token, kind) {
  try {
    if (!tokenSecret() || typeof token !== 'string' || !token.includes('.')) return null;
    const [p, sig] = token.split('.');
    if (!p || !sig) return null;
    const expect = b64uEncode(crypto.createHmac('sha256', tokenSecret()).update(p).digest());
    if (!timingSafeEq(sig, expect)) return null;
    const body = JSON.parse(b64uDecode(p).toString('utf8'));
    if (body.kind !== kind) return null;
    if (typeof body.exp !== 'number' || Date.now() > body.exp) return null;
    return body;
  } catch (_) {
    return null;
  }
}

// ── Idempotency keys (client-supplied, safe charset) ────────────────────
function isIdemKey(v) {
  return typeof v === 'string' && v.length >= 8 && v.length <= 128 && /^[A-Za-z0-9\-_.:]+$/.test(v);
}
function idemKeyFrom(req, body) {
  const h = req.headers && (req.headers['idempotency-key'] || req.headers['x-idempotency-key']);
  const v = (typeof h === 'string' && h) || (body && body.idempotency_key) || '';
  if (!v) return '';
  return isIdemKey(v) ? v : null; // null = malformed
}

// ── CSV injection defence (shared with frontend export) ─────────────────
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  // Neutralize formula injection: prefix risky leading chars
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  // Always quote + escape quotes
  return '"' + s.replace(/"/g, '""') + '"';
}

// ── HTML escaping (server-side message templating) ──────────────────────
function escHtml(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

module.exports = {
  TEMPLATE_FILES, STANDARD_PRICE, CUSTOM_PRICE, MIN_CHARGE, COUPONS,
  basePriceFor, discountFor,
  isStr, isDigits, isEmail, isHex, isRzpId,
  setCors, allowedOrigin, fail, serverError,
  redisRestConfig, rateLimit, rateLimitGlobal, enforceRateLimit, clientIp,
  adminConfigured, verifyAdminCredentials, adminHashNeedsUpgrade, mintAdminToken, verifyAdminToken,
  hashPasswordScrypt, verifyPasswordHash, adminTokenVersion,
  requireAdmin, bearerToken, timingSafeEq, sha256Hex, ADMIN_SESSION_TTL_MS,
  claimPaymentId,
  keyMode, activeKeyMode, assertKeyEnv,
  verifyWebhookSignature,
  signToken, verifyToken, tokenSecret,
  isIdemKey, idemKeyFrom,
  csvCell, escHtml,
  b64uEncode, b64uDecode,
};
