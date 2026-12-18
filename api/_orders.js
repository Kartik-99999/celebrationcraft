// api/_orders.js — persistent order store (zero deps, Node 18+).
// Server-side record of every payment attempt: created -> paid / failed /
// cancelled / refunded. This store (not the browser) decides who paid.
//
// Backends:
//   1. Upstash Redis REST (production on Vercel serverless) when
//      an explicit UPSTASH_REDIS_REST_* or Vercel KV_REST_API_* writable pair is set.
//   2. JSON file + in-memory cache otherwise (local dev, tests). Set
//      ORDERS_FILE to choose the path (tests use a temp file).
//
// payment_id has UNIQUE semantics: claimPaymentId() returns false when the
// id is already mapped to a DIFFERENT order (duplicate prevention).
'use strict';

const fs = require('fs');
const {randomUUID} = require('node:crypto');
const path = require('path');
const db = require('./_db');
const lib = require('./_lib');

// Backend precedence: Postgres (transactional) > Upstash Redis (shared) >
// local file (single-instance dev/test only).
function usePg() {
  const o = backendOverride();
  if (o) return o === 'pg';
  return db.dbEnabled();
}
function isProd() {
  return process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
}
function storeMode() {
  if (usePg()) return 'pg';
  if (useUpstash()) return 'upstash';
  return 'file';
}
// Every payment-gating endpoint must call this first: production without a
// durable shared store fails LOUDLY instead of silently forking paid state
// across serverless instances.
function requireDurableStore(res) {
  if (isProd() && storeMode() === 'file') {
    console.error('[orders] FATAL: production payment endpoint hit with file-backed store; refusing');
    lib.fail(res, 503, 'Payments are temporarily unavailable. Please try again shortly.');
    return false;
  }
  return true;
}

function backendOverride() {
  const v = String(process.env.ORDERS_BACKEND || '').toLowerCase();
  return v === 'pg' || v === 'upstash' || v === 'file' ? v : '';
}
function useUpstash() {
  const o = backendOverride();
  if (o && o !== 'upstash') return false;
  return Boolean(lib.redisRestConfig());
}

function storeFile() {
  if (process.env.ORDERS_FILE) return process.env.ORDERS_FILE;
  try {
    fs.mkdirSync('/tmp/cc_data', { recursive: true });
    return '/tmp/cc_data/orders.json';
  } catch (_) {
    return path.join(__dirname, '..', 'data', 'orders.json');
  }
}

// ── File backend ──────────────────────────────────────────────────────
let _mem = null;

function loadDb() {
  if (_mem) return _mem;
  _mem = { orders: {}, rzp: {}, pay: {}, idem: {}, events: {} };
  try {
    const f = storeFile();
    if (fs.existsSync(f)) {
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (raw && typeof raw === 'object') {
        for (const k of ['orders', 'rzp', 'pay', 'idem', 'events']) {
          if (raw[k] && typeof raw[k] === 'object') _mem[k] = raw[k];
        }
      }
    }
  } catch (_) { /* corrupt file -> start empty, never crash payment flow */ }
  return _mem;
}

function saveDb() {
  try {
    const f = storeFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(_mem));
  } catch (_) { /* disk failure -> in-memory copy still serves this instance */ }
}

// Test hook: drop the in-memory cache so tests can point at a fresh file.
function _resetCache() { _mem = null; }

// ── Upstash backend (minimal REST client) ─────────────────────────────
async function uz(cmd) {
  const cfg = lib.redisRestConfig();
  if (!cfg) throw new Error('Redis REST is not configured.');
  const resp = await fetch(`${cfg.url}/${cmd.join('/')}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (!resp.ok) throw new Error(`upstash ${resp.status}`);
  return resp.json();
}
async function uzJson(cmd) {
  const cfg = lib.redisRestConfig();
  if (!cfg) throw new Error('Redis REST is not configured.');
  const resp = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!resp.ok) throw new Error(`upstash ${resp.status}`);
  return resp.json();
}

// State compare-and-set keeps a concurrent failure from downgrading paid
// state and a concurrent capture from reviving a refund.
const TRANSITION = `
local raw = redis.call('GET', KEYS[1])
if raw ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1
`;

function parseRedisOrder(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw); } catch (_) { return JSON.parse(decodeURIComponent(raw)); }
}

const K = {
  order: (id) => `cc:order:${id}`,
  rzp: (id) => `cc:rzp:${id}`,
  pay: (id) => `cc:pay:${id}`,
  idem: (k) => `cc:idem:${k}`,
  evt: (e) => `cc:evt:${e}`,
};

// A leased lock prevents parallel Preview retries from opening two provider drafts.
const localCreates = new Set();
async function reserveCreation(key) {
  if (!key) return async () => {};
  if (storeMode() === 'upstash') {
    const lockKey = `cc:creating:${key}`;
    const token = randomUUID();
    const {result,error} = await uzJson(['SET', lockKey, token, 'NX', 'EX', 120]);
    if(error) throw new Error('Could not reserve order creation.');
    if(result !== 'OK') return null;
    return async () => {
      await uzJson(['EVAL',
        "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
        '1',lockKey,token]);
    };
  }
  if (localCreates.has(key)) return null;
  localCreates.add(key);
  return async () => { localCreates.delete(key); };
}

// ── Public API (all async; file backend resolves immediately) ──────────
async function create(record) {
  if (!record || !record.id) throw new Error('order id required');
  const rec = { ...record, history: [{ t: new Date().toISOString(), ev: 'created', status: record.status || 'created' }] };
  if (usePg()) return db.pgCreate(rec); // authoritative; may throw ORDER_CONFLICT
  if (useUpstash()) {
    await uz(['SET', K.order(rec.id), encodeURIComponent(JSON.stringify(rec))]);
    if (rec.rzp_order_id) await uz(['SET', K.rzp(rec.rzp_order_id), encodeURIComponent(rec.id)]);
    if (rec.idempotency_key) await uz(['SET', K.idem(rec.idempotency_key), encodeURIComponent(rec.id)]);
    if (rec.payment_id) await uz(['SET', K.pay(rec.payment_id), encodeURIComponent(rec.id)]);
    await db.mirrorOrder(rec); // Postgres dual-write (no-op when unconfigured)
    return rec;
  }
  const dbFile = loadDb();
  dbFile.orders[rec.id] = rec;
  if (rec.rzp_order_id) dbFile.rzp[rec.rzp_order_id] = rec.id;
  if (rec.idempotency_key) dbFile.idem[rec.idempotency_key] = rec.id;
  if (rec.payment_id) dbFile.pay[rec.payment_id] = rec.id;
  saveDb();
  await db.mirrorOrder(rec); // Postgres dual-write (no-op when unconfigured)
  return rec;
}

async function findById(id, { strict = false } = {}) {
  if (!id) return null;
  if (usePg()) return db.pgFindById(id);
  if (useUpstash()) {
    try {
      const r = await uz(['GET', K.order(id)]);
      return parseRedisOrder(r && r.result);
    } catch (err) { if (strict) throw err; return null; }
  }
  return loadDb().orders[id] || null;
}

async function _findViaIndex(map, key, upstashKeyFn, { strict = false } = {}) {
  if (!key) return null;
  if (useUpstash()) {
    try {
      const r = await uz(['GET', upstashKeyFn(key)]);
      const id = r && r.result ? decodeURIComponent(r.result) : null;
      return id ? await findById(id, { strict }) : null;
    } catch (err) { if (strict) throw err; return null; }
  }
  const id = loadDb()[map][key];
  return id ? loadDb().orders[id] || null : null;
}

async function findByRzpOrderId(rzpId, options) {
  if (usePg()) return db.pgFindByRzpOrderId(rzpId);
  return _findViaIndex('rzp', rzpId, K.rzp, options);
}
async function findByPaymentId(payId, options) {
  if (usePg()) return db.pgFindByPaymentId(payId);
  return _findViaIndex('pay', payId, K.pay, options);
}
async function findByIdempotencyKey(k) {
  if (usePg()) return db.pgFindByIdempotencyKey(k);
  return _findViaIndex('idem', k, K.idem);
}

async function update(id, patch, historyEv, allowedStatuses) {
  if (usePg()) return db.pgUpdate(id, patch, historyEv, allowedStatuses);
  const redis = useUpstash();
  const snapshot = redis && allowedStatuses ? (await uz(['GET', K.order(id)])).result : undefined;
  const rec = redis && allowedStatuses ? parseRedisOrder(snapshot) : await findById(id, { strict: Boolean(allowedStatuses) });
  if (!rec || (allowedStatuses && !allowedStatuses.includes(rec.status))) return null;
  const from = rec.status;
  Object.assign(rec, patch);
  rec.updated_at = new Date().toISOString();
  rec.history = rec.history || [];
  rec.history.push({ t: rec.updated_at, ev: historyEv || 'update', from, to: rec.status });
  if (redis) {
    if (allowedStatuses) {
      const changed = await uzJson(['EVAL', TRANSITION, 1, K.order(id), snapshot, JSON.stringify(rec)]);
      if (Number(changed.result) === 0) return null;
      if (Number(changed.result) !== 1) throw new Error('Could not confirm Redis state transition.');
    } else {
      await uz(['SET', K.order(id), encodeURIComponent(JSON.stringify(rec))]);
    }
    if (rec.rzp_order_id) await uz(['SET', K.rzp(rec.rzp_order_id), encodeURIComponent(id)]);
    if (rec.payment_id) await uz(['SET', K.pay(rec.payment_id), encodeURIComponent(id)]);
    await db.mirrorOrder(rec);
    return rec;
  }
  const dbFile = loadDb();
  dbFile.orders[id] = rec;
  if (rec.rzp_order_id) dbFile.rzp[rec.rzp_order_id] = id;
  if (rec.payment_id) dbFile.pay[rec.payment_id] = id;
  saveDb();
  await db.mirrorOrder(rec);
  return rec;
}

// UNIQUE(payment_id): false when already claimed by a DIFFERENT order.
async function claimPaymentId(paymentId, orderId) {
  if (!paymentId || !orderId) return false;
  if (usePg()) return db.pgClaimPaymentId(paymentId, orderId);
  const existing = await findByPaymentId(paymentId);
  if (existing && existing.id !== orderId) return false;
  if (useUpstash()) {
    await uz(['SETNX', K.pay(paymentId), encodeURIComponent(orderId)]);
    const r = await uz(['GET', K.pay(paymentId)]);
    const owner = r && r.result ? decodeURIComponent(r.result) : null;
    return owner === orderId;
  }
  const dbFile = loadDb();
  if (dbFile.pay[paymentId] && dbFile.pay[paymentId] !== orderId) return false;
  dbFile.pay[paymentId] = orderId;
  saveDb();
  return true;
}

// Webhook event idempotency: true when this event was already processed.
async function isEventSeen(eventId, { strict = false } = {}) {
  if (!eventId) return false;
  if (usePg()) return db.pgEventSeen(eventId);
  if (useUpstash()) {
    try {
      const r = await uz(['GET', K.evt(eventId)]);
      return Boolean(r && r.result);
    } catch (err) { if (strict) throw err; return false; }
  }
  return Boolean(loadDb().events[eventId]);
}

async function markEventSeen(eventId) {
  if (!eventId) return;
  if (usePg()) return db.pgMarkEventSeen(eventId);
  if (useUpstash()) {
    await uz(['SET', K.evt(eventId), '1']);
    return;
  }
  loadDb().events[eventId] = 1;
  saveDb();
}

// Atomic claim: true ONLY for the first claimant (fixes check-then-act race
// between isEventSeen and markEventSeen under concurrent webhook delivery).
async function claimEvent(eventId) {
  if (!eventId) return false;
  if (usePg()) return db.pgClaimEvent(eventId);
  if (useUpstash()) {
    const r = await uz(['SETNX', K.evt(eventId), '1']);
    return Boolean(r && Number(r.result) === 1); // 1 = newly set, 0 = existed
  }
  const dbFile = loadDb();
  if (dbFile.events[eventId]) return false;
  dbFile.events[eventId] = 1;
  saveDb();
  return true;
}

module.exports = {
  create, reserveCreation, findById, findByRzpOrderId, findByPaymentId, findByIdempotencyKey,
  update, claimPaymentId, isEventSeen, markEventSeen, claimEvent,
  useUpstash, usePg, isProd, storeMode, requireDurableStore, storeFile, _resetCache,
};
