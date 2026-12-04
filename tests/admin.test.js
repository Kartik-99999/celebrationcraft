// tests/admin.test.js — P4 admin dashboard data tests (node --test, zero deps).
'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD_HASH = crypto.createHash('sha256').update('pw', 'utf8').digest('hex');
process.env.ADMIN_SESSION_SECRET = 'test-secret-that-is-long-enough-0123456789';
const ROOT = path.join(__dirname, '..');

const lib = require('../api/_lib');
const adminData = require('../api/admin-data');

function mockReq({ method = 'GET', headers = {}, query = {}, ip = '9.9.9.9' } = {}) {
  return { method, body: {}, headers, query, socket: { remoteAddress: ip } };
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
  return { ok: status < 300, status, text: async () => JSON.stringify(obj), headers: { get: (h) => (h === 'content-range' ? '*/3' : null) } };
}
let realFetch;
beforeEach(() => { realFetch = global.fetch; });
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_KEY;
});
const adminHeaders = () => ({ authorization: 'Bearer ' + lib.mintAdminToken() });

describe('(A1) admin-data endpoint', () => {
  it('requires admin auth and configured DB', async () => {
    const anon = mockRes();
    await adminData(mockReq({}), anon);
    assert.equal(anon.statusCode, 401);
    const noDb = mockRes();
    await adminData(mockReq({ headers: adminHeaders(), query: { section: 'summary' } }), noDb);
    assert.equal(noDb.statusCode, 501);
  });

  it('summary derives revenue/series/templates from real rows only', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    const today = new Date().toISOString();
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rest/v1/orders')) {
        return jsonResp([
          { id: 'a', status: 'paid', final_amount_inr: 100, template_file: 't1.html', created_at: today },
          { id: 'b', status: 'paid', final_amount_inr: 79, template_file: 't1.html', created_at: today },
          { id: 'c', status: 'created', final_amount_inr: 100, template_file: 't2.html', created_at: today },
        ]);
      }
      if (u.includes('/rest/v1/deliveries')) return jsonResp([{ status: 'sent' }, { status: 'queued' }]);
      return jsonResp([{}]);
    };
    const res = mockRes();
    await adminData(mockReq({ headers: adminHeaders(), query: { section: 'summary' } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.revenue, 179);
    assert.equal(res.body.data.totalOrders, 3);
    assert.equal(res.body.data.templates[0].orders, 2);
    assert.equal(res.body.data.series7.length, 7);
    assert.equal(res.body.data.series7[6].rev, 179);
  });

  it('orders list supports search/filter/pagination with UI shape', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    let seenUrl = '';
    global.fetch = async (url) => {
      if (String(url).includes('/rest/v1/orders')) seenUrl = String(url);
      if (seenUrl.includes('/rest/v1/orders') && String(url).includes('/rest/v1/orders')) {
        return jsonResp([{ id: 'cc_1', status: 'paid', final_amount_inr: 100, template_file: 't1.html', customer_name: 'A', created_at: 'x' }]);
      }
      return jsonResp([{}]);
    };
    const res = mockRes();
    await adminData(mockReq({ headers: adminHeaders(), query: { section: 'orders', status: 'paid', q: 'A', page: '2', per: '10' } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.rows[0].amount, 100);
    assert.equal(res.body.data.total, 3);
    assert.ok(seenUrl.includes('status=eq.paid') && seenUrl.includes('offset=10'), 'filters passed to DB');
  });

  it('health reports integration state without secrets', async () => {
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'svc';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_x';
    global.fetch = async () => jsonResp([{}]);
    const res = mockRes();
    await adminData(mockReq({ headers: adminHeaders(), query: { section: 'health' } }), res);
    assert.equal(res.body.data.db, true);
    assert.equal(res.body.data.razorpay, 'test');
    assert.ok(!JSON.stringify(res.body).includes('svc'), 'no secrets leaked');
    delete process.env.RAZORPAY_KEY_ID;
  });
});

describe('(A2) dashboard honesty', () => {
  it('no hardcoded revenue/rating; live mode + demo labelling present', () => {
    const html = fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8');
    assert.ok(!html.includes('5.0 ★'), 'fake rating removed');
    assert.ok(html.includes('/api/admin-data?section=summary'), 'loads live summary');
    assert.ok(html.includes('Live database') && html.includes('Demo data (local)'), 'source labelled');
    assert.ok(html.includes('Avg. Rating (no ratings yet)'), 'rating honest');
    assert.ok(html.includes("getAllOrders().filter(o=>o.status==='paid'||o.status==='delivered')"), 'revenue counts paid only');
  });
});
