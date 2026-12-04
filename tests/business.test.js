// tests/business.test.js — P5 coupon/limits/custom/metrics tests (zero deps).
'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
process.env.RAZORPAY_KEY_ID = 'rzp_test_xxxx';
process.env.RAZORPAY_KEY_SECRET = 'testsecretkey';
process.env.ENTITLEMENT_SECRET = 'test-entitlement-secret-0123456789abcdef';

const ROOT = path.join(__dirname, '..');
const db = require('../api/_db');
const store = require('../api/_orders');
const createOrder = require('../api/create-order');

function mockReq({ method = 'POST', body = {}, headers = {}, ip = '9.9.9.9' } = {}) {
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
function jsonResp(obj, status = 200) {
  return { ok: status < 300, status, text: async () => JSON.stringify(obj), headers: { get: () => null } };
}

let realFetch;
beforeEach(() => {
  realFetch = global.fetch;
  process.env.ORDERS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-biz-')), 'o.json');
  process.env.ORDERS_BACKEND = 'file';
  store._resetCache();
  process.env.SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'svc';
});
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_KEY;
  delete process.env.ORDERS_BACKEND;
});

describe('(B1) atomic coupon claiming', () => {
  it('DB coupon values win over the static table', async () => {
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rpc/claim_coupon')) {
        return jsonResp([{ code: 'WELCOME100', kind: 'flat', value: 50, max_discount_inr: null }]);
      }
      return jsonResp([{}]);
    };
    const claimed = await db.claimCoupon('welcome100');
    assert.equal(claimed.ok, true);
    assert.deepEqual(db.discountFromCoupon(claimed.coupon, 100), { code: 'WELCOME100', discount: 50 });
    assert.deepEqual(db.discountFromCoupon({ code: 'X', kind: 'percent', value: 50, max: 200 }, 1000), { code: 'X', discount: 200 });
    assert.deepEqual(db.discountFromCoupon(null, 100), { code: '', discount: 0 });
  });

  it('expired/exhausted coupons reject with a clear message', async () => {
    global.fetch = async (url) => {
      if (String(url).includes('/rpc/claim_coupon')) {
        return { ok: false, status: 409, text: async () => '{"message":"coupon unavailable"}', headers: { get: () => null } };
      }
      return jsonResp([{}]);
    };
    const claimed = await db.claimCoupon('OLD100');
    assert.equal(claimed.ok, false);
    assert.match(claimed.error, /expired, exhausted, or invalid/);
    const res = mockRes();
    await createOrder(mockReq({ body: { template: 't1-luxury-birthday.html', coupon: 'OLD100' }, ip: '10.6.6.1' }), res);
    assert.equal(res.statusCode, 400);
  });

  it('limit-1 coupon: first checkout wins, concurrent second is rejected', async () => {
    let uses = 0;
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rpc/claim_coupon')) {
        uses += 1;
        if (uses > 1) {
          return { ok: false, status: 409, text: async () => '{"message":"coupon unavailable"}', headers: { get: () => null } };
        }
        return jsonResp([{ code: 'ONE100', kind: 'flat', value: 100, max_discount_inr: null }]);
      }
      return jsonResp([{}]);
    };
    // Two different customers race for the single use (free-claim path: no Razorpay needed).
    const r1 = mockRes();
    const r2 = mockRes();
    await Promise.all([
      createOrder(mockReq({ body: { template: 't1-luxury-birthday.html', coupon: 'ONE100', idempotency_key: 'race-key-1' }, ip: '10.6.6.2' }), r1),
      createOrder(mockReq({ body: { template: 't1-luxury-birthday.html', coupon: 'ONE100', idempotency_key: 'race-key-2' }, ip: '10.6.6.3' }), r2),
    ]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    assert.deepEqual(codes, [200, 400], 'exactly one winner');
    const winner = r1.statusCode === 200 ? r1 : r2;
    assert.equal(winner.body.free, true);
  });

  it('same-key retry replays without burning another use', async () => {
    let claims = 0;
    global.fetch = async (url) => {
      if (String(url).includes('/rpc/claim_coupon')) {
        claims += 1;
        return jsonResp([{ code: 'ONE100', kind: 'flat', value: 100, max_discount_inr: null }]);
      }
      return jsonResp([{}]);
    };
    const b = { template: 't1-luxury-birthday.html', coupon: 'ONE100', idempotency_key: 'replay-k' };
    const r1 = mockRes();
    await createOrder(mockReq({ body: b, ip: '10.6.6.4' }), r1);
    assert.equal(r1.statusCode, 200);
    const r2 = mockRes();
    await createOrder(mockReq({ body: b, ip: '10.6.6.4' }), r2);
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.body.deduplicated, true);
    assert.equal(claims, 1, 'replay claimed zero additional uses');
  });
});

describe('(B2) custom workflow + honest metrics', () => {
  it('fresh-install schema ships claim_coupon (parity with migration-004)', () => {
    const schema = fs.readFileSync(path.join(ROOT, 'supabase', 'schema.sql'), 'utf8');
    assert.ok(schema.includes('create or replace function claim_coupon'), 'schema lacks claim_coupon');
    assert.ok(schema.includes('used_count = used_count + 1'), 'claim not atomic in schema');
  });

  it('custom-design manual workflow is documented', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'docs', 'CUSTOM_DESIGNS.md'), 'utf8');
    assert.ok(doc.includes('48'), 'SLA stated');
    assert.ok(doc.includes('WhatsApp'), 'contact channel stated');
    assert.ok(doc.match(/manual/i), 'manual nature explicit');
  });

  it('no unsupported marketing metrics survive in production pages', () => {
    const banned = [/10,?000\+?\s*(customers|sites|users)/i, /4\.[89]\s*★/, /#1\s*(in|rated)/i,
      /25\+?\s*templates/i, /Rs\s?199/i, /celebrationcraft\.in\/site\//];
    for (const p of ['index.html', 'customize.html', 'checkout.html', 'generator.html', 'admin.html', 'app.html']) {
      const c = fs.readFileSync(path.join(ROOT, p), 'utf8');
      for (const re of banned) {
        assert.ok(!re.test(c), `${p} contains unsupported claim ${re}`);
      }
    }
  });
});
