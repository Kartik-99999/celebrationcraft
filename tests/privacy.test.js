// tests/privacy.test.js — P3 access-revocation + privacy tests (zero deps).
'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
process.env.ENTITLEMENT_SECRET = 'test-entitlement-secret-0123456789abcdef';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.ORDERS_BACKEND = 'file';

const lib = require('../api/_lib');
const store = require('../api/_orders');
const unpub = require('../api/unpublish-site');
const del = require('../api/delete-site');
const site = require('../api/site');
const photo = require('../api/photo');

function mockReq({ method = 'POST', body = {}, headers = {}, ip = '9.9.9.9', query = {}, url = '/' } = {}) {
  return { method, body, headers, query, url, socket: { remoteAddress: ip } };
}
function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.body = o; return res; };
  res.send = (o) => { res.body = o; return res; };
  res.end = () => res;
  return res;
}
function jsonResp(obj, status = 200) {
  return { ok: status < 300, status, text: async () => JSON.stringify(obj), headers: { get: () => null } };
}

let realFetch;
let calls;
beforeEach(() => {
  realFetch = global.fetch;
  calls = [];
  process.env.ORDERS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-priv-')), 'o.json');
  store._resetCache();
  process.env.SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'svc';
});
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_KEY;
});
async function paidToken() {
  await store.create({
    id: 'cc_priv1', status: 'paid', template: 't1-luxury-birthday.html',
    amount_rs: 100, rzp_order_id: 'order_priv1', payment_id: 'pay_priv1',
  });
  return lib.signToken('entitlement',
    { order_id: 'order_priv1', payment_id: 'pay_priv1', local_order_id: 'cc_priv1' }, 3600000);
}

describe('(PR1) revocation on unpublish/delete/expire', () => {
  it('unpublish deletes bytes first; storage failure aborts with 502', async () => {
    const order = [];
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      order.push(`${opts.method || 'GET'} ${u.split('?')[0].split('/').slice(-2).join('/')}`);
      if (u.includes('/rest/v1/sites') && (opts.method || 'GET') === 'GET') {
        return jsonResp([{ id: 's_testsite01', status: 'published', order_id: 'cc_priv1' }]);
      }
      return jsonResp([{}]);
    };
    const tok = await paidToken();
    const ok = mockRes();
    await unpub(mockReq({ body: { entitlement: tok, site_id: 's_testsite01' } }), ok);
    assert.equal(ok.statusCode, 200);
    const delIdx = order.findIndex((s) => s.startsWith('DELETE '));
    const patchIdx = order.findIndex((s) => s.startsWith('PATCH '));
    assert.ok(delIdx >= 0, 'storage DELETE issued');
    assert.ok(patchIdx > delIdx, 'bytes revoked before status flip');

    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/storage/v1/object/')) return jsonResp({ e: 1 }, 500);
      if (u.includes('/rest/v1/sites')) return jsonResp([{ id: 's_x', status: 'published', order_id: 'cc_priv1' }]);
      return jsonResp([{}]);
    };
    let patched = false;
    const origFetch = global.fetch;
    global.fetch = async (url, opts = {}) => {
      if ((opts.method || 'GET') === 'PATCH') patched = true;
      return origFetch(url, opts);
    };
    const fail = mockRes();
    await unpub(mockReq({ body: { entitlement: tok, site_id: 's_testsite02' } }), fail);
    assert.equal(fail.statusCode, 502);
    assert.equal(patched, false, 'status untouched when revoke fails');
  });

  it('delete erases site bytes + photo bytes + photo rows, keeps financial rows', async () => {
    const dels = [];
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      const m = opts.method || 'GET';
      if (m === 'DELETE') dels.push(u);
      if (u.includes('/rest/v1/sites') && m === 'GET') {
        return jsonResp([{ id: 's_testsite01', status: 'published', order_id: 'cc_priv1' }]);
      }
      if (u.includes('/rest/v1/photos') && m === 'GET') {
        return jsonResp([
          { id: 'ph1', storage_path: 'cc_priv1/a.jpg' },
          { id: 'ph2', storage_path: 'cc_priv1/b.png' },
        ]);
      }
      return jsonResp([{}]);
    };
    const tok = await paidToken();
    const res = mockRes();
    await del(mockReq({ body: { entitlement: tok, site_id: 's_testsite01' } }), res);
    assert.equal(res.statusCode, 200);
    assert.ok(dels.some((u) => u.includes('/storage/v1/object/sites/s_testsite01')), 'site bytes removed');
    assert.ok(dels.some((u) => u.includes('/storage/v1/object/photos/') && u.includes('a.jpg') && u.includes('b.png')), 'photo bytes removed');
    assert.ok(dels.some((u) => u.includes('/rest/v1/photos')), 'photo rows removed');
    assert.ok(!dels.some((u) => u.includes('/rest/v1/orders') || u.includes('/rest/v1/payments')), 'financial rows retained');
  });

  it('expired gateway hit revokes bytes, marks expired, still serves 410', async () => {
    const ops = [];
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      ops.push(`${opts.method || 'GET'} ${u}`);
      if (u.includes('/rest/v1/sites') && (opts.method || 'GET') === 'GET') {
        return jsonResp([{ id: 's_testsite01', status: 'published', expires_at: '2020-01-01T00:00:00Z' }]);
      }
      return jsonResp([{}]);
    };
    const res = mockRes();
    await site(mockReq({ method: 'GET', query: { id: 's_testsite01' } }), res);
    assert.equal(res.statusCode, 410);
    assert.ok(ops.some((s) => s.startsWith('DELETE ') && s.includes('/storage/v1/object/sites/')), 'expired bytes revoked');
    assert.ok(ops.some((s) => s.startsWith('PATCH ') && s.includes('/rest/v1/sites')), 'marked expired');
  });

  it('photo URLs are short-lived (1h) and re-gated on every hit', async () => {
    let signBody = null;
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/storage/v1/object/sign/')) {
        signBody = JSON.parse(opts.body);
        return jsonResp({ signedURL: '/s/abc' });
      }
      if (u.includes('/rest/v1/photos')) return jsonResp([{ id: 'photo-0001', order_id: 'cc_priv1', storage_path: 'p/a.jpg' }]);
      if (u.includes('/rest/v1/sites')) return jsonResp([{ id: 's_x' }]);
      return jsonResp([{}]);
    };
    const res = mockRes();
    await photo(mockReq({ method: 'GET', query: { id: 'photo-0001' } }), res);
    assert.equal(res.statusCode, 302);
    assert.equal(signBody.expiresIn, 3600, 'signed URL lives at most 1h');
  });

  it('generated content stays off the application origin', () => {
    const db = require('../api/_db');
    const appHost = new URL(process.env.PUBLIC_BASE_URL).host;
    const storeHost = new URL(db.storagePublicUrl('sites', 's_x/index.html')).host;
    assert.notEqual(appHost, storeHost, 'storage origin must differ from app origin');
  });
});
