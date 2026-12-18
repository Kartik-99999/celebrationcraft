// tests/payments.test.js — P0 server-authoritative payment tests (node --test).
// Covers: idempotency, free-coupon path, strict HMAC+reconciliation verify,
// verified webhooks, failure/cancel/refund tracking, duplicate prevention,
// test/prod separation, and the invariant that unpaid/failed/wrong-signature
// NEVER grants paid rights. Run: npm test
'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');

// ── Test-only env (never real secrets) ──
process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
delete process.env.ALLOW_TEST_KEYS;
process.env.RAZORPAY_KEY_ID = 'rzp_test_xxxxpaytest';
process.env.RAZORPAY_KEY_SECRET = 'paytestsecretkey';
process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_testsecret';
process.env.ENTITLEMENT_SECRET = 'entitlement-test-secret-min-32-chars-ok';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD_HASH = crypto.createHash('sha256').update('x', 'utf8').digest('hex');
process.env.ADMIN_SESSION_SECRET = 'test-secret-that-is-long-enough-0123456789';
process.env.ALLOWED_ORIGINS = 'https://celebrationcraft.in';
process.env.ORDERS_FILE = path.join(os.tmpdir(), `cc-pay-test-${process.pid}.json`);
try { fs.unlinkSync(process.env.ORDERS_FILE); } catch (_) { /* fresh */ }

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const lib = require('../api/_lib');
const store = require('../api/_orders');
store._resetCache();

// ── Stub the Razorpay SDK (no network, count order mints) ──
let razorpayCalls = [];
class FakeRazorpay {
  constructor() {
    this.orders = {
      create: async (opts) => {
        razorpayCalls.push(opts);
        return { id: `order_TEST${razorpayCalls.length}abc`, amount: opts.amount, currency: opts.currency || 'INR' };
      },
    };
  }
}
const _origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'razorpay') return FakeRazorpay;
  return _origLoad.call(this, request, ...rest);
};

// ── Mocks ──
let _ip = 100;
const freshIp = () => `10.20.0.${(_ip += 1)}`;
function mockReq({ method = 'POST', body = {}, headers = {}, ip = freshIp() } = {}) {
  return { method, body, headers, socket: { remoteAddress: ip } };
}
function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.body = o; return res; };
  res.end = () => res;
  return res;
}
const sigFor = (orderId, payId) =>
  crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${orderId}|${payId}`).digest('hex');
// Razorpay REST stub: per-URL order/payment payloads.
function stubRzp({ order, payment, failAll = false }) {
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    if (failAll) throw new Error('network down');
    if (String(url).includes('/payments/')) {
      return payment === null ? { ok: false } : { ok: true, json: async () => payment };
    }
    return order === null ? { ok: false } : { ok: true, json: async () => order };
  };
  return () => { global.fetch = realFetch; };
}
async function createPaidOrder(verify, create, coupon = '') {
  const cRes = mockRes();
  await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon } }), cRes);
  assert.equal(cRes.statusCode, 200);
  const orderId = cRes.body.order_id;
  const payId = `pay_TEST${orderId.slice(-6)}${Math.floor(Math.random() * 1e6)}`;
  const restore = stubRzp({
    order: { id: orderId, amount: 10000, amount_paid: 10000, currency: 'INR', status: 'paid' },
    payment: { id: payId, order_id: orderId, amount: 10000, currency: 'INR', status: 'captured' },
  });
  try {
    const vRes = mockRes();
    await verify(mockReq({ body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sigFor(orderId, payId) } }), vRes);
    assert.equal(vRes.statusCode, 200);
    assert.equal(vRes.body.verified, true);
    return { orderId, payId, entitlement: vRes.body.entitlement };
  } finally {
    restore();
  }
}

beforeEach(() => { store._resetCache(); });

describe('test/prod separation', () => {
  it('keyMode classifies test/live/unknown; test keys work outside prod', () => {
    assert.equal(lib.keyMode('rzp_test_abc'), 'test');
    assert.equal(lib.keyMode('rzp_live_abc'), 'live');
    assert.equal(lib.keyMode('bogus'), 'unknown');
    assert.deepEqual(lib.assertKeyEnv(), { ok: true, mode: 'test' });
  });

  it('Vercel Preview is sandbox-only even with NODE_ENV=production', async () => {
    const create = require('../api/create-order');
    const previous = { ...process.env };
    process.env.NODE_ENV = 'production';
    process.env.VERCEL_ENV = 'preview';
    delete process.env.ALLOW_TEST_KEYS;
    try {
      assert.deepEqual(lib.assertKeyEnv(), { ok: true, mode: 'test' });

      // Preview still refuses non-durable payment state; no SDK call occurs.
      process.env.ORDERS_BACKEND = 'file';
      const before = razorpayCalls.length;
      const sandboxRes = mockRes();
      await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), sandboxRes);
      assert.equal(sandboxRes.statusCode, 503);
      assert.match(sandboxRes.body.error, /temporarily unavailable/i);
      assert.equal(razorpayCalls.length, before);

      process.env.RAZORPAY_KEY_ID = 'rzp_live_' + 'preview_fixture';
      process.env.ALLOW_TEST_KEYS = 'true';
      assert.deepEqual(lib.assertKeyEnv(), { ok: false, mode: 'live', error: 'Payments are not configured.' });
      const liveRes = mockRes();
      await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), liveRes);
      assert.equal(liveRes.statusCode, 503);
      assert.equal(liveRes.body.error, 'Payments are not configured.');
      assert.equal(razorpayCalls.length, before);

      process.env.RAZORPAY_KEY_ID = 'unknown';
      assert.equal(lib.assertKeyEnv().ok, false);
      process.env.RAZORPAY_KEY_ID = previous.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;
      assert.equal(lib.assertKeyEnv().ok, false);
    } finally {
      for (const key of ['NODE_ENV', 'VERCEL_ENV', 'ALLOW_TEST_KEYS', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'ORDERS_BACKEND']) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });

  it('production refuses test keys and missing keys (fail closed)', async () => {
    const create = require('../api/create-order');
    process.env.VERCEL_ENV = 'production';
    try {
      assert.equal(lib.assertKeyEnv().ok, false);
      const res = mockRes();
      await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), res);
      assert.equal(res.statusCode, 503);
      assert.ok(!String(res.body.error || '').includes('test'), 'must not disclose key mode');
    } finally {
      delete process.env.VERCEL_ENV;
    }
    const saved = process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_ID;
    try {
      assert.equal(lib.assertKeyEnv().ok, false);
    } finally {
      process.env.RAZORPAY_KEY_ID = saved;
    }
  });
});

describe('create-order idempotency + duplicate prevention', () => {
  it('same Idempotency-Key returns the same order; Razorpay minted once', async () => {
    const create = require('../api/create-order');
    razorpayCalls = [];
    const key = 'idem-key-aaa-001';
    const r1 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' }, headers: { 'idempotency-key': key } }), r1);
    assert.equal(r1.statusCode, 200);
    assert.ok(r1.body.order_id);
    const r2 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' }, headers: { 'idempotency-key': key } }), r2);
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.body.order_id, r1.body.order_id);
    assert.equal(r2.body.deduplicated, true);
    assert.equal(razorpayCalls.length, 1);
  });

  it('different keys mint different orders; malformed key rejected', async () => {
    const create = require('../api/create-order');
    razorpayCalls = [];
    const a = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' }, headers: { 'idempotency-key': 'idem-key-bbb-002' } }), a);
    const b = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' }, headers: { 'idempotency-key': 'idem-key-ccc-003' } }), b);
    assert.notEqual(a.body.order_id, b.body.order_id);
    assert.equal(razorpayCalls.length, 2);
    const bad = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', idempotency_key: 'x' } }), bad);
    assert.equal(bad.statusCode, 400);
  });

  it('non-zero below-minimum totals are rejected, never sent to Razorpay', async () => {
    const create = require('../api/create-order');
    razorpayCalls = [];
    const res = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon: 'CELEBRATE50' } }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(razorpayCalls.length, 0);
  });
});

describe('zero-value promo path (WELCOME100 on Rs 100)', () => {
  it('mints a signed free-claim token without touching Razorpay', async () => {
    const create = require('../api/create-order');
    razorpayCalls = [];
    const res = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon: 'WELCOME100' } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.free, true);
    assert.ok(res.body.claim_token);
    assert.ok(!res.body.key, 'no gateway key needed for free orders');
    assert.equal(razorpayCalls.length, 0);
    const tok = lib.verifyToken(res.body.claim_token, 'free-claim');
    assert.ok(tok && tok.local_order_id === res.body.local_order_id);
  });

  it('claim grants paid rights once; re-claim is idempotent; tampered token fails', async () => {
    const create = require('../api/create-order');
    const claim = require('../api/claim-free-order');
    const status = require('../api/order-status');
    const cRes = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon: 'WELCOME100' } }), cRes);
    const token = cRes.body.claim_token;

    const bad = mockRes();
    await claim(mockReq({ body: { claim_token: token.slice(0, -4) + 'AAAA' } }), bad);
    assert.equal(bad.body.verified, false);

    const r1 = mockRes();
    await claim(mockReq({ body: { claim_token: token } }), r1);
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.body.verified, true);
    assert.ok(r1.body.entitlement);

    const r2 = mockRes();
    await claim(mockReq({ body: { claim_token: token } }), r2);
    assert.equal(r2.body.verified, true); // idempotent retry succeeds

    const sRes = mockRes();
    await status(mockReq({ body: { entitlement: r1.body.entitlement } }), sRes);
    assert.equal(sRes.body.paid, true);
  });
});

describe('verify-payment: strict HMAC + reconciliation', () => {
  it('wrong signature never verifies and never grants paid rights', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const status = require('../api/order-status');
    const cRes = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), cRes);
    const orderId = cRes.body.order_id;
    const payId = 'pay_WRONGSIG001';
    const vRes = mockRes();
    await verify(mockReq({ body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: '0'.repeat(64) } }), vRes);
    assert.equal(vRes.statusCode, 400);
    assert.equal(vRes.body.verified, false);
    const sRes = mockRes();
    await status(mockReq({ body: { order_id: orderId, payment_id: payId } }), sRes);
    assert.equal(sRes.body.paid, false);
  });

  it('failed payment status never verifies', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const cRes = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), cRes);
    const orderId = cRes.body.order_id;
    const payId = 'pay_FAILED00001';
    const restore = stubRzp({
      order: { id: orderId, amount: 10000, amount_paid: 0, currency: 'INR', status: 'attempted' },
      payment: { id: payId, order_id: orderId, amount: 10000, currency: 'INR', status: 'failed' },
    });
    try {
      const vRes = mockRes();
      await verify(mockReq({ body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sigFor(orderId, payId) } }), vRes);
      assert.equal(vRes.body.verified, false);
      const rec = await store.findByRzpOrderId(orderId);
      assert.equal(rec.status, 'failed');
    } finally {
      restore();
    }
  });

  it('amount / currency / order linkage mismatches never verify', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const cases = [
      { payment: (o, p) => ({ ...p, amount: 5000 }), label: 'amount' },
      { payment: (o, p) => ({ ...p, currency: 'USD' }), label: 'currency' },
      { payment: (o, p) => ({ ...p, order_id: 'order_SOMEOTHERR' }), label: 'order-link' },
    ];
    for (const [i, c] of cases.entries()) {
      const cRes = mockRes();
      await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), cRes);
      const orderId = cRes.body.order_id;
      const payId = `pay_MISMATCH00${i}`;
      const base = { id: payId, order_id: orderId, amount: 10000, currency: 'INR', status: 'captured' };
      const restore = stubRzp({
        order: { id: orderId, amount: 10000, amount_paid: 10000, currency: 'INR', status: 'paid' },
        payment: c.payment(null, base),
      });
      try {
        const vRes = mockRes();
        await verify(mockReq({ body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sigFor(orderId, payId) } }), vRes);
        assert.equal(vRes.body.verified, false, `${c.label} mismatch must not verify`);
      } finally {
        restore();
      }
    }
  });

  it('valid HMAC + captured amounts permits same-order recovery, never cross-order reuse', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const status = require('../api/order-status');
    const c1 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), c1);
    const orderA = c1.body.order_id;
    const payA = 'pay_REPLAY00001';
    const restore = stubRzp({
      order: { id: orderA, amount: 10000, amount_paid: 10000, currency: 'INR', status: 'paid' },
      payment: { id: payA, order_id: orderA, amount: 10000, currency: 'INR', status: 'captured' },
    });
    try {
      const v1 = mockRes();
      await verify(mockReq({ body: { razorpay_order_id: orderA, razorpay_payment_id: payA, razorpay_signature: sigFor(orderA, payA) } }), v1);
      assert.equal(v1.statusCode, 200);
      assert.equal(v1.body.verified, true);
      assert.ok(v1.body.entitlement);

      const replay = mockRes();
      await verify(mockReq({ body: { razorpay_order_id: orderA, razorpay_payment_id: payA, razorpay_signature: sigFor(orderA, payA) } }), replay);
      assert.equal(replay.statusCode, 200);
      assert.equal(replay.body.verified, true);
      assert.ok(replay.body.entitlement);

      // Paid rights ARE granted for the legitimately verified pair.
      const sRes = mockRes();
      await status(mockReq({ body: { order_id: orderA, payment_id: payA } }), sRes);
      assert.equal(sRes.body.paid, true);
    } finally {
      restore();
    }
    // Same payment_id against a DIFFERENT order (valid HMAC for that pair) → duplicate.
    const c2 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), c2);
    const orderB = c2.body.order_id;
    const restore2 = stubRzp({
      order: { id: orderB, amount: 10000, amount_paid: 10000, currency: 'INR', status: 'paid' },
      payment: { id: payA, order_id: orderB, amount: 10000, currency: 'INR', status: 'captured' },
    });
    try {
      const dup = mockRes();
      await verify(mockReq({ body: { razorpay_order_id: orderB, razorpay_payment_id: payA, razorpay_signature: sigFor(orderB, payA) } }), dup);
      assert.equal(dup.statusCode, 409);
      assert.equal(dup.body.verified, false);
    } finally {
      restore2();
    }
  });

  it('authorized-only remains pending; a durable write failure is retryable with the same callback', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const created = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), created);
    const id = created.body.order_id, paymentId = 'pay_RECOVERYfixture';
    const order = { id, amount: 10000, amount_paid: 0, currency: 'INR', status: 'attempted' };
    const payment = { id: paymentId, order_id: id, amount: 10000, currency: 'INR', status: 'authorized' };
    const body = { razorpay_order_id: id, razorpay_payment_id: paymentId, razorpay_signature: sigFor(id, paymentId) };
    const restore = stubRzp({ order, payment });
    const originalUpdate = store.update;
    try {
      const pending = mockRes();
      await verify(mockReq({ body }), pending);
      assert.equal(pending.statusCode, 202);
      assert.equal(pending.body.retryable, true);
      assert.ok(!pending.body.entitlement);
      assert.equal(await store.findByPaymentId(paymentId), null);
      assert.equal((await store.findByRzpOrderId(id)).status, 'created');
      Object.assign(order, { status: 'paid', amount_paid: 10000 });
      payment.status = 'captured';
      store.update = async () => { throw new Error('synthetic write outage'); };
      const unavailable = mockRes();
      await verify(mockReq({ body }), unavailable);
      assert.equal(unavailable.statusCode, 503);
      assert.equal(unavailable.body.retryable, true);
      assert.ok(!unavailable.body.entitlement);
      store.update = originalUpdate;
      const retry = mockRes();
      await verify(mockReq({ body }), retry);
      assert.equal(retry.statusCode, 200);
      assert.ok(retry.body.entitlement);
    } finally {
      store.update = originalUpdate;
      restore();
    }
  });

  it('fails closed when Razorpay cannot confirm (network down)', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const cRes = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), cRes);
    const orderId = cRes.body.order_id;
    const payId = 'pay_NETDOWN0001';
    const restore = stubRzp({ order: null, payment: null, failAll: true });
    try {
      const vRes = mockRes();
      await verify(mockReq({ body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sigFor(orderId, payId) } }), vRes);
      assert.equal(vRes.body.verified, false);
    } finally {
      restore();
    }
  });
});

describe('verified webhooks + refund tracking', () => {
  const whSig = (raw) => crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');

  it('rejects unsigned / forged webhooks without touching order state', async () => {
    const create = require('../api/create-order');
    const webhook = require('../api/razorpay-webhook');
    const cRes = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), cRes);
    const raw = JSON.stringify({ event: 'payment.captured', id: 'evt_FORGED001', payload: { payment: { entity: { id: 'pay_X', order_id: cRes.body.order_id, amount: 10000 } } } });
    const noSig = mockRes();
    await webhook(mockReq({ body: raw, headers: {} }), noSig);
    assert.equal(noSig.statusCode, 401);
    const badSig = mockRes();
    await webhook(mockReq({ body: raw, headers: { 'x-razorpay-signature': '0'.repeat(64) } }), badSig);
    assert.equal(badSig.statusCode, 401);
    const rec = await store.findByRzpOrderId(cRes.body.order_id);
    assert.equal(rec.status, 'created');
  });

  it('verified payment.captured marks paid; replay of same event is deduped', async () => {
    const create = require('../api/create-order');
    const webhook = require('../api/razorpay-webhook');
    const status = require('../api/order-status');
    const cRes = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), cRes);
    const orderId = cRes.body.order_id;
    const payId = 'pay_WEBHOOK0001';
    const raw = JSON.stringify({
      event: 'payment.captured', id: 'evt_CAPTURE001',
      payload: { payment: { entity: { id: payId, order_id: orderId, amount: 10000, currency: 'INR', status: 'captured' } } },
    });
    const headers = { 'x-razorpay-signature': whSig(raw) };
    const w1 = mockRes();
    await webhook(mockReq({ body: raw, headers }), w1);
    assert.equal(w1.statusCode, 200);
    const sRes = mockRes();
    await status(mockReq({ body: { order_id: orderId, payment_id: payId } }), sRes);
    assert.equal(sRes.body.paid, true);
    const w2 = mockRes();
    await webhook(mockReq({ body: raw, headers }), w2);
    assert.equal(w2.body.deduplicated, true);
  });

  it('webhook-first callback recovers; a transient webhook write is never acknowledged as done', async () => {
    const verify = require('../api/verify-payment');
    const create = require('../api/create-order');
    const webhook = require('../api/razorpay-webhook');
    const created = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), created);
    const id = created.body.order_id, paymentId = 'pay_WEBHOOKrecover';
    const event = { event: 'payment.captured', id: 'evt_WEBHOOKrecover',
      payload: { payment: { entity: { id: paymentId, order_id: id, amount: 10000, currency: 'INR', status: 'captured' } } } };
    const raw = JSON.stringify(event, null, 2);
    const req = () => {
      const stream = require('node:stream').Readable.from([Buffer.from(raw)]);
      stream.method = 'POST';
      stream.headers = { 'x-razorpay-signature': whSig(raw) };
      Object.defineProperty(stream, 'body', { get() { throw new Error('must not touch lazy body parser'); } });
      return stream;
    };
    const originalUpdate = store.update;
    const restore = stubRzp({
      order: { id, amount: 10000, amount_paid: 10000, currency: 'INR', status: 'paid' },
      payment: { id: paymentId, order_id: id, amount: 10000, currency: 'INR', status: 'captured' },
    });
    try {
      store.update = async () => { throw new Error('synthetic webhook write outage'); };
      const fail = mockRes();
      await webhook(req(), fail);
      assert.equal(fail.statusCode, 503);
      assert.equal(await store.isEventSeen(event.id), false);
      store.update = originalUpdate;
      const okay = mockRes();
      await webhook(req(), okay);
      assert.equal(okay.statusCode, 200);
      assert.equal(await store.isEventSeen(event.id), true);
      const callback = mockRes();
      await verify(mockReq({ body: {
        razorpay_order_id: id, razorpay_payment_id: paymentId, razorpay_signature: sigFor(id, paymentId),
      } }), callback);
      assert.equal(callback.statusCode, 200);
      assert.ok(callback.body.entitlement);
    } finally {
      store.update = originalUpdate;
      restore();
    }
  });

  it('webhook amount mismatch is rejected; refunds revoke paid rights', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const webhook = require('../api/razorpay-webhook');
    const status = require('../api/order-status');
    const { orderId, payId, entitlement } = await createPaidOrder(verify, create);
    // Forged-amount capture event against an unpaid order → recorded as failed.
    const c2 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), c2);
    const rawBad = JSON.stringify({
      event: 'payment.captured', id: 'evt_BADAMT0001',
      payload: { payment: { entity: { id: 'pay_BADAMT00001', order_id: c2.body.order_id, amount: 1, currency: 'INR', status: 'captured' } } },
    });
    await webhook(mockReq({ body: rawBad, headers: { 'x-razorpay-signature': whSig(rawBad) } }), mockRes());
    const tampered = await store.findByRzpOrderId(c2.body.order_id);
    assert.equal(tampered.status, 'failed');
    // Refund the paid order → paid rights revoked.
    const rawRefund = JSON.stringify({
      event: 'refund.processed', id: 'evt_REFUND00001',
      payload: { refund: { entity: { id: 'rfnd_TEST000001', payment_id: payId } } },
    });
    const rw = mockRes();
    await webhook(mockReq({ body: rawRefund, headers: { 'x-razorpay-signature': whSig(rawRefund) } }), rw);
    assert.equal(rw.statusCode, 200);
    const refunded = await store.findByRzpOrderId(orderId);
    assert.equal(refunded.status, 'refunded');
    const sRes = mockRes();
    await status(mockReq({ body: { entitlement } }), sRes);
    assert.equal(sRes.body.paid, false);
  });
});

describe('failure / cancel tracking can never grant or revive rights', () => {
  it('records failed + cancelled; paid orders are never downgraded', async () => {
    const create = require('../api/create-order');
    const verify = require('../api/verify-payment');
    const evt = require('../api/payment-event');
    const status = require('../api/order-status');
    const c1 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), c1);
    const fRes = mockRes();
    await evt(mockReq({ body: { razorpay_order_id: c1.body.order_id, outcome: 'failed', reason: 'bank declined' } }), fRes);
    assert.equal(fRes.body.recorded, true);
    assert.equal((await store.findByRzpOrderId(c1.body.order_id)).status, 'failed');

    const c2 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), c2);
    await evt(mockReq({ body: { razorpay_order_id: c2.body.order_id, outcome: 'cancelled' } }), mockRes());
    assert.equal((await store.findByRzpOrderId(c2.body.order_id)).status, 'cancelled');

    // Unknown order: acknowledged, no rights.
    const unk = mockRes();
    await evt(mockReq({ body: { razorpay_order_id: 'order_UNKNOWN9999', outcome: 'failed' } }), unk);
    assert.equal(unk.body.recorded, true);

    // Paid order + late failure report → stays paid.
    const { orderId, payId } = await createPaidOrder(verify, create);
    const late = mockRes();
    await evt(mockReq({ body: { razorpay_order_id: orderId, outcome: 'failed', reason: 'late' } }), late);
    assert.equal(late.body.status, 'paid');
    const sRes = mockRes();
    await status(mockReq({ body: { order_id: orderId, payment_id: payId } }), sRes);
    assert.equal(sRes.body.paid, true);

    // The event endpoint has no outcome that mints paid.
    const bad = mockRes();
    await evt(mockReq({ body: { razorpay_order_id: orderId, outcome: 'paid' } }), bad);
    assert.equal(bad.statusCode, 400);
  });
});

describe('order-status gate: unpaid never reads as paid', () => {
  it('created/failed/cancelled orders, garbage ids, forged tokens → paid:false', async () => {
    const create = require('../api/create-order');
    const status = require('../api/order-status');
    const cRes = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html' } }), cRes);
    const unpaid = mockRes();
    await status(mockReq({ body: { order_id: cRes.body.order_id, payment_id: 'pay_NOTPAID0001' } }), unpaid);
    assert.equal(unpaid.body.paid, false);

    const garbage = mockRes();
    await status(mockReq({ body: { order_id: 'order_NOPE0000001', payment_id: 'pay_NOPE00000001' } }), garbage);
    assert.equal(garbage.body.paid, false);

    const forged = mockRes();
    await status(mockReq({ body: { entitlement: 'forged.token' } }), forged);
    assert.equal(forged.body.paid, false);

    // Cross-customer token: entitlement for another order + this order id → still not paid.
    const wrongPair = mockRes();
    await status(mockReq({ body: { order_id: cRes.body.order_id, payment_id: 'pay_REPLAY00001' } }), wrongPair);
    assert.equal(wrongPair.body.paid, false);
  });
});

describe('payment frontend: no simulated success, server-gated', () => {
  it('checkout uses idempotency + free-claim + outcome reporting + entitlement', () => {
    const html = read('checkout.html');
    for (const token of ['Idempotency-Key', 'claimFreeOrder', '/api/claim-free-order',
      'reportOutcome', '/api/payment-event', 'cc_entitlement', '/api/order-status']) {
      if (token === '/api/order-status') continue; // generator owns this call
      assert.ok(html.includes(token), `checkout.html missing ${token}`);
    }
  });

  it('no client-minted paid order ids remain in any page', () => {
    for (const f of ['app.html', 'customize.html', 'generator.html', 'checkout.html']) {
      const c = read(f);
      assert.ok(!c.includes("'ORD'+Date.now()"), `${f}: client-minted ORD id`);
      assert.ok(!c.includes('"ORD"+Date.now()'), `${f}: client-minted ORD id`);
      assert.ok(!c.includes("'VERIFIED'"), `${f}: VERIFIED fallback`);
    }
    assert.ok(!read('app.html').includes('✓ Paid!'), 'app.html: simulated paid success');
    assert.ok(!read('customize.html').includes("status: 'paid'"), 'customize.html: pre-payment paid flag');
  });

  it('generator starts only behind the server order-status gate', () => {
    const html = read('generator.html');
    assert.ok(html.includes('/api/order-status'), 'generator must call order-status');
    assert.ok(html.includes('Payment required'), 'generator must block unpaid sessions');
    assert.ok(html.includes('data.paid === true'), 'generator must require paid === true');
  });

  it('new payment APIs are rate-limited and never echo internals', () => {
    for (const f of ['api/razorpay-webhook.js', 'api/claim-free-order.js', 'api/payment-event.js', 'api/order-status.js', 'api/_orders.js']) {
      const c = read(f);
      if (f !== 'api/_orders.js') assert.ok(c.includes('enforceRateLimit'), `${f} missing rate limit`);
      assert.ok(!c.includes('err.message }') && !c.includes('error: err.message'), `${f} leaks err.message`);
    }
    // Webhook secret + entitlement secret documented without real values.
    const env = read('.env.example');
    assert.ok(env.includes('RAZORPAY_WEBHOOK_SECRET=whsec_'), '.env.example missing webhook secret');
    assert.ok(env.includes('ENTITLEMENT_SECRET='), '.env.example missing entitlement secret');
    assert.ok(env.includes('UPSTASH_REDIS_REST_URL='), '.env.example missing upstash config');
    // Placeholders only: any key-shaped line must carry the XXX placeholder marker.
    for (const line of env.split('\n')) {
      if (/rzp_(test|live)_[A-Za-z0-9]{6,}/.test(line)) {
        assert.ok(line.includes('XXX'), `.env.example leaks real key: ${line.slice(0, 40)}`);
      }
    }
  });
});
