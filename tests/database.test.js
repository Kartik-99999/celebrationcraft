// tests/database.test.js — P2 persistence regression tests (node --test, zero deps).
// Schema presence, Supabase REST mirror, photo upload validation. Run: npm test
'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
process.env.ENTITLEMENT_SECRET = 'test-entitlement-secret-0123456789abcdef';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;

const lib = require('../api/_lib');
const db = require('../api/_db');
const store = require('../api/_orders');
const uploadPhoto = require('../api/upload-photo');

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

// 1x1 red JPEG (valid magic bytes), base64
const JPEG_B64 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AK//Z';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let realFetch;
let calls;
beforeEach(() => {
  realFetch = global.fetch;
  calls = [];
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-db-')), 'orders.json');
  process.env.ORDERS_FILE = tmp;
  process.env.ORDERS_BACKEND = 'file'; // this file tests the file+mirror path; pg is covered in persistence.test.js
  store._resetCache();
});
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_KEY;
});

function stubFetch(handler) {
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body });
    return handler(String(url), opts);
  };
}
function jsonResp(obj, status = 200) {
  return { ok: status < 300, status, text: async () => JSON.stringify(obj), headers: { get: () => null } };
}

describe('(D1) schema + seed cover the full data model', () => {
  it('schema.sql defines all 12 tables with constraints + RLS', () => {
    const sql = read('supabase/schema.sql');
    for (const t of ['customers', 'admin_users', 'templates', 'orders', 'payments',
      'coupons', 'photos', 'sites', 'deliveries', 'refunds', 'audit_logs', 'app_settings']) {
      assert.ok(sql.includes(`create table if not exists ${t} (`), `missing table ${t}`);
      assert.ok(sql.includes(`alter table ${t} enable row level security`), `missing RLS ${t}`);
    }
    assert.ok(sql.includes('rzp_payment_id text not null unique'), 'UNIQUE payment id');
    assert.ok(sql.includes('dedupe_key text not null unique'), 'UNIQUE delivery dedupe');
    assert.ok(sql.includes('idempotency_key text unique'), 'UNIQUE idempotency key');
    assert.ok(!sql.toLowerCase().includes('policy '), 'no public RLS policies (deny-by-default)');
  });

  it('seed.sql mirrors registry.json (28 templates) + server coupons', () => {
    const seed = read('supabase/seed.sql');
    const registry = JSON.parse(read('templates/registry.json'));
    assert.equal(registry.templates.length, 28);
    for (const t of registry.templates) {
      assert.ok(seed.includes(`'${t.file}'`), `seed missing ${t.file}`);
    }
    for (const c of Object.keys(lib.COUPONS)) {
      assert.ok(seed.includes(`'${c}'`), `seed missing coupon ${c}`);
    }
    assert.ok(!seed.includes('Harshita'), 'no demo identities in seed');
  });
});

describe('(D2) Postgres dual-write mirror', () => {
  it('mirror is a no-op without Supabase env (no fetch calls)', async () => {
    let fetched = false;
    global.fetch = async () => { fetched = true; throw new Error('must not fetch'); };
    await db.mirrorOrder({ id: 'cc_x', status: 'paid', template: 't1-luxury-birthday.html' });
    assert.equal(fetched, false);
  });

  it('paid orders upsert orders + payments rows with mapped fields', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    stubFetch(async () => jsonResp([{}]));
    await db.mirrorOrder({
      id: 'cc_1', status: 'paid', template: 't1-luxury-birthday.html',
      coupon: 'FIRST21', amount_rs: 79, discount: 21, rzp_order_id: 'order_abc',
      payment_id: 'pay_abc', idempotency_key: 'k1', customer_name: 'Asha',
      occasion: 'birthday', method: 'upi',
    });
    const posts = calls.filter((c) => c.method === 'POST' && c.url.includes('/rest/v1/orders'));
    assert.equal(posts.length, 1);
    const row = JSON.parse(posts[0].body);
    assert.equal(row.id, 'cc_1');
    assert.equal(row.final_amount_inr, 79);
    assert.equal(row.discount_inr, 21);
    assert.equal(row.base_amount_inr, 100);
    assert.equal(row.status, 'paid');
    const pay = calls.find((c) => c.method === 'POST' && c.url.includes('/rest/v1/payments'));
    assert.ok(pay, 'payment row upserted');
    assert.equal(JSON.parse(pay.body).rzp_payment_id, 'pay_abc');
  });

  it('custom builds keep the FK valid via custom-build.html row', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    stubFetch(async () => jsonResp([{}]));
    await db.mirrorOrder({ id: 'cc_c', status: 'created', template: 'custom', amount_rs: 500 });
    const tpl = calls.find((c) => c.url.includes('/rest/v1/templates'));
    assert.ok(tpl, 'custom template row ensured');
    const orderPost = calls.find((c) => c.url.includes('/rest/v1/orders'));
    assert.equal(JSON.parse(orderPost.body).template_file, 'custom-build.html');
  });

  it('store.create/update keep working and trigger the mirror', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    stubFetch(async () => jsonResp([{}]));
    await store.create({ id: 'cc_m', status: 'created', template: 't1-luxury-birthday.html', amount_rs: 100 });
    await store.update('cc_m', { status: 'paid', payment_id: 'pay_m' }, 'paid');
    assert.ok(calls.some((c) => c.url.includes('/rest/v1/orders')), 'mirror called on write');
    const rec = await store.findById('cc_m');
    assert.equal(rec.status, 'paid');
  });
});

describe('(D3) photo upload endpoint', () => {
  async function paidSetup() {
    await store.create({
      id: 'cc_up1', status: 'paid', template: 't1-luxury-birthday.html',
      amount_rs: 100, rzp_order_id: 'order_up1', payment_id: 'pay_up1',
    });
    return lib.signToken('entitlement',
      { order_id: 'order_up1', payment_id: 'pay_up1', local_order_id: 'cc_up1' },
      60 * 60 * 1000);
  }

  it('returns honest 501 when storage is not configured', async () => {
    const res = mockRes();
    await uploadPhoto(mockReq({ body: {} }), res);
    assert.equal(res.statusCode, 501);
    assert.match(res.body.error, /not configured/);
  });

  it('rejects unpaid/forged upload attempts with 403', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    for (const bad of [undefined, 'forged.token', lib.signToken('entitlement', { order_id: 'order_nope', payment_id: 'pay_nope' }, 60000)]) {
      const res = mockRes();
      await uploadPhoto(mockReq({ body: { entitlement: bad } }), res);
      assert.equal(res.statusCode, 403);
    }
  });

  it('rejects non-images and type/content mismatches', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    stubFetch(async (url, opts) => jsonResp(opts.method === 'GET' ? [] : [{}]));
    const tok = await paidSetup();
    const bad1 = mockRes();
    await uploadPhoto(mockReq({ body: {
      entitlement: tok, filename: 'x.jpg', content_type: 'image/jpeg',
      data_base64: Buffer.from('not-an-image-at-all').toString('base64'),
    } }), bad1);
    assert.equal(bad1.statusCode, 400);
    const bad2 = mockRes();
    await uploadPhoto(mockReq({ body: {
      entitlement: tok, filename: 'x.png', content_type: 'image/png', data_base64: JPEG_B64,
    } }), bad2);
    assert.equal(bad2.statusCode, 400);
    const bad3 = mockRes();
    await uploadPhoto(mockReq({ body: {
      entitlement: tok, filename: 'x.gif', content_type: 'image/gif', data_base64: PNG_B64,
    } }), bad3);
    assert.equal(bad3.statusCode, 400);
  });

  it('uploads a valid photo: storage PUT + photos row + audit', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    stubFetch(async (url, opts) => {
      if (url.includes('/storage/v1/object/')) return jsonResp({ Key: 'ok' });
      if (opts.method === 'GET') return jsonResp([]);
      if (url.includes('/rest/v1/photos')) return jsonResp([{ id: 'photo-1' }]);
      return jsonResp([{}]);
    });
    const tok = await paidSetup();
    const res = mockRes();
    await uploadPhoto(mockReq({ body: {
      entitlement: tok, filename: 'party.jpg', content_type: 'image/jpeg', data_base64: JPEG_B64,
    } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.photo_id, 'photo-1');
    assert.ok(calls.some((c) => c.url.includes('/storage/v1/object/photos/cc_up1/')), 'stored under order prefix');
    assert.ok(calls.some((c) => c.url.includes('/rest/v1/audit_logs')), 'audited');
  });

  it('enforces the per-order photo cap', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    stubFetch(async (url, opts) => jsonResp(opts.method === 'GET' ? new Array(12).fill({ id: 'x' }) : [{}]));
    const tok = await paidSetup();
    const res = mockRes();
    await uploadPhoto(mockReq({ body: {
      entitlement: tok, filename: 'p.jpg', content_type: 'image/jpeg', data_base64: JPEG_B64,
    } }), res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /already has 12 photos/);
  });
});
