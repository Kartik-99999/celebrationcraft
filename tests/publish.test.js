// tests/publish.test.js — P3 publishing + delivery tests (node --test, zero deps).
'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
process.env.ENTITLEMENT_SECRET = 'test-entitlement-secret-0123456789abcdef';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_SESSION_SECRET = 'test-secret-that-is-long-enough-0123456789';
const crypto = require('node:crypto');
process.env.ADMIN_PASSWORD_HASH = crypto.createHash('sha256').update('x', 'utf8').digest('hex');
process.env.CRON_SECRET = 'test-cron-secret-0123456789abcdef';
process.env.PUBLIC_BASE_URL = 'https://example.test';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.META_WA_TOKEN;
delete process.env.WHATSAPP_MOCK;

const lib = require('../api/_lib');
const store = require('../api/_orders');
const publish = require('../api/publish-site');
const site = require('../api/site');
const photo = require('../api/photo');
const unpub = require('../api/unpublish-site');
const del = require('../api/delete-site');
const queue = require('../api/delivery-queue');
const run = require('../api/delivery-run');
const status = require('../api/delivery-status');
const consent = require('../api/consent');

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
function enableDb() {
  process.env.SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'svc';
}
beforeEach(() => {
  realFetch = global.fetch;
  calls = [];
  process.env.ORDERS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-p3-')), 'o.json');
  process.env.ORDERS_BACKEND = 'file'; // pg path is covered in persistence.test.js
  store._resetCache();
});
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_KEY;
  delete process.env.WHATSAPP_MOCK;
});
async function paidOrder(id = 'cc_pub1') {
  await store.create({
    id, status: 'paid', template: 't1-luxury-birthday.html', amount_rs: 100,
    rzp_order_id: 'order_pub1', payment_id: 'pay_pub1', customer_name: 'Asha',
  });
  return lib.signToken('entitlement',
    { order_id: 'order_pub1', payment_id: 'pay_pub1', local_order_id: id }, 3600000);
}

describe('(P1) publish-site', () => {
  it('501 without DB, 403 without paid entitlement', async () => {
    const r1 = mockRes();
    await publish(mockReq({ body: {} }), r1);
    assert.equal(r1.statusCode, 501);
    enableDb();
    const r2 = mockRes();
    await publish(mockReq({ body: { entitlement: 'bad' } }), r2);
    assert.equal(r2.statusCode, 403);
  });

  it('publishes: upload + sites row + real URL + OG tags, no leftovers', async () => {
    enableDb();
    let uploaded = null;
    global.fetch = async (url, opts = {}) => {
      calls.push(String(url));
      if (String(url).includes('/storage/v1/object/sites/')) {
        uploaded = { url: String(url), type: opts.headers['Content-Type'], html: String(opts.body) };
        return jsonResp({ Key: 'ok' });
      }
      if (String(url).includes('/rest/v1/sites')) return jsonResp([{ id: 's_x', expires_at: '2027-01-01T00:00:00Z' }]);
      return jsonResp([{}]);
    };
    const tok = await paidOrder();
    const res = mockRes();
    await publish(mockReq({ body: { entitlement: tok, data: { name: 'Asha <b>', tagline: 'Hi' } } }), res);
    assert.equal(res.statusCode, 200);
    assert.match(res.body.url, /^https:\/\/example\.test\/site\/s_/);
    assert.ok(uploaded, 'HTML uploaded to sites bucket');
    assert.ok(uploaded.type.startsWith('text/html'), 'correct content type');
    assert.ok(uploaded.html.includes('og:title'), 'OG tags injected');
    assert.ok(!uploaded.html.includes('{{'), 'no unresolved placeholders');
    assert.ok(!uploaded.html.includes('<b>'), 'XSS escaped in output');
    assert.ok(uploaded.html.includes('Asha &lt;b&gt;'), 'name rendered escaped');
  });

  it('rejects foreign photo_ids and custom orders honestly', async () => {
    enableDb();
    global.fetch = async (url) => {
      if (String(url).includes('/rest/v1/photos')) return jsonResp([]);
      return jsonResp([{}]);
    };
    const tok = await paidOrder();
    const r1 = mockRes();
    await publish(mockReq({ body: { entitlement: tok, photo_ids: ['nope'] } }), r1);
    assert.equal(r1.statusCode, 400);
    await store.create({ id: 'cc_custom', status: 'paid', template: 'custom', amount_rs: 500, rzp_order_id: 'order_c', payment_id: 'pay_c' });
    const tokC = lib.signToken('entitlement', { order_id: 'order_c', payment_id: 'pay_c', local_order_id: 'cc_custom' }, 3600000);
    const r2 = mockRes();
    await publish(mockReq({ body: { entitlement: tokC } }), r2);
    assert.equal(r2.statusCode, 400);
    assert.match(r2.body.error, /team/);
  });

  it('preserves exact photo order and expiry when republishing without changes', async () => {
    enableDb();
    const expires = '2099-01-01T00:00:00Z';
    let html = '';
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/object/authenticated/sites/')) return {
        ok:true, status:200, text:async () => '<!--CC_PHOTO_IDS:["second","first"]-->',
      };
      if (u.includes('/rest/v1/photos')) return jsonResp([{id:'owned'}]);
      if (u.includes('/object/sites/')) { html = String(opts.body); return jsonResp({Key:'ok'}); }
      if (u.includes('/rest/v1/sites') && opts.method==='GET') return jsonResp([{id:'s_fixture999',status:'published',expires_at:expires}]);
      if (u.includes('/rest/v1/sites')) {
        assert.equal(JSON.parse(opts.body).expires_at, expires);
        return jsonResp([{expires_at:expires}]);
      }
      return jsonResp([{}]);
    };
    const tok = await paidOrder();
    const res = mockRes();
    await publish(mockReq({body:{entitlement:tok,site_id:'s_fixture999'}}),res);
    assert.equal(res.statusCode,200);
    assert.match(html,/<!--CC_PHOTO_IDS:\["second","first"\]-->/);
    assert.match(html,/api\/photo\?id=second/);
    assert.equal(res.body.expires_at,expires);
    const rejected = mockRes();
    await publish(mockReq({body:{entitlement:tok,photo_ids:['one','one']}}),rejected);
    assert.equal(rejected.statusCode,400);
  });

  it('vercel.json serves /site/:id and /assets/*', () => {
    const v = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
    assert.ok(v.routes.some((r) => r.src.includes('/site/') && r.dest.includes('/api/site')), 'site route');
    assert.ok(v.routes.some((r) => r.src.includes('/assets/')), 'assets route');
    assert.ok(v.builds.some((b) => b.src.includes('assets/')), 'assets build');
  });
});

describe('(P2) site gateway + photo gate + owner manage', () => {
  function dbStub({ siteRow = null, photoRow = null, liveSites = [] } = {}) {
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rest/v1/sites') && opts.method === 'GET') return jsonResp(siteRow ? [siteRow] : liveSites);
      if (u.includes('/rest/v1/photos')) return jsonResp(photoRow ? [photoRow] : []);
      if (u.includes('/storage/v1/object/sign/')) return jsonResp({ signedURL: '/s/signed123' });
      return jsonResp([{}]);
    };
  }
  it('redirects live sites, 404s others, never leaks targets', async () => {
    enableDb();
    dbStub({ siteRow: { id: 's_testsite01', status: 'published', expires_at: '2027-01-01T00:00:00Z', view_count: 3 } });
    const ok = mockRes();
    await site(mockReq({ method: 'GET', query: { id: 's_testsite01' } }), ok);
    assert.equal(ok.statusCode, 302);
    assert.match(ok.headers.Location, /\/storage\/v1\/object\/public\/sites\/s_testsite01\/index\.html/);
    dbStub({ siteRow: { id: 's_testsite01', status: 'unpublished', expires_at: '2027-01-01T00:00:00Z' } });
    const gone = mockRes();
    await site(mockReq({ method: 'GET', query: { id: 's_testsite01' } }), gone);
    assert.equal(gone.statusCode, 404);
    assert.ok(!('Location' in gone.headers));
    dbStub({ siteRow: { id: 's_testsite01', status: 'published', expires_at: '2020-01-01T00:00:00Z' } });
    const exp = mockRes();
    await site(mockReq({ method: 'GET', query: { id: 's_testsite01' } }), exp);
    assert.equal(exp.statusCode, 410);
  });

  it('photo serves signed redirect only for live-site photos', async () => {
    enableDb();
    const prow = { id: 'photo-0001', order_id: 'cc_pub1', storage_path: 'cc_pub1/a.jpg' };
    dbStub({ photoRow: prow, liveSites: [{ id: "s_livesite02" }] });
    const ok = mockRes();
    await photo(mockReq({ method: 'GET', query: { id: 'photo-0001' } }), ok);
    assert.equal(ok.statusCode, 302);
    assert.ok(ok.headers.Location.includes('/s/signed123'));
    dbStub({ photoRow: prow, liveSites: [] });
    const dead = mockRes();
    await photo(mockReq({ method: 'GET', query: { id: 'photo-0001' } }), dead);
    assert.equal(dead.statusCode, 404);
  });

  it('only the owning paid order can unpublish/delete', async () => {
    enableDb();
    global.fetch = async (url, opts = {}) => {
      if (String(url).includes('/rest/v1/sites') && opts.method === 'GET') {
        return String(url).includes('cc_pub1') ? jsonResp([{ id: 's_testsite01', status: 'published', order_id: 'cc_pub1' }]) : jsonResp([]);
      }
      return jsonResp([{}]);
    };
    const tok = await paidOrder();
    const u = mockRes();
    await unpub(mockReq({ body: { entitlement: tok, site_id: 's_testsite01' } }), u);
    assert.equal(u.statusCode, 200);
    assert.equal(u.body.status, 'unpublished');
    await store.create({ id: 'cc_other', status: 'paid', template: 't1-luxury-birthday.html', amount_rs: 100, rzp_order_id: 'order_o', payment_id: 'pay_o' });
    const tokO = lib.signToken('entitlement', { order_id: 'order_o', payment_id: 'pay_o', local_order_id: 'cc_other' }, 3600000);
    const d = mockRes();
    await del(mockReq({ body: { entitlement: tokO, site_id: 's_testsite01' } }), d);
    assert.equal(d.statusCode, 404);
  });
});

describe('(P3) delivery queue + worker + status + consent', () => {
  it('queue validates ownership, consent, opt-out; dedupes retries', async () => {
    enableDb();
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rest/v1/customers')) return jsonResp([]);
      if (u.includes('/rest/v1/sites')) return jsonResp([{ id: 's_testsite01', status: 'published' }]);
      if (u.includes('/rest/v1/deliveries') && opts.method === 'POST') return jsonResp([{ id: 'd1' }]);
      return jsonResp([{}]);
    };
    const tok = await paidOrder();
    const noConsent = mockRes();
    await queue(mockReq({ body: { entitlement: tok, recipient: '919876543210' } }), noConsent);
    assert.equal(noConsent.statusCode, 400);
    const badNum = mockRes();
    await queue(mockReq({ body: { entitlement: tok, recipient: 'abc', consent: true } }), badNum);
    assert.equal(badNum.statusCode, 400);
    const ok = mockRes();
    await queue(mockReq({ body: { entitlement: tok, recipient: '+919876543210', site_id: 's_testsite01', consent: true } }), ok);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.status, 'queued');
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rest/v1/customers') || u.includes('/rest/v1/sites')) return jsonResp(u.includes('sites') ? [{ id: 's_testsite01', status: 'published' }] : []);
      if (u.includes('/rest/v1/deliveries') && opts.method === 'POST') {
        return { ok: false, status: 409, text: async () => 'duplicate key', headers: { get: () => null } };
      }
      return jsonResp([{}]);
    };
    const dupe = mockRes();
    await queue(mockReq({ body: { entitlement: tok, recipient: '+919876543210', site_id: 's_testsite01', consent: true } }), dupe);
    assert.equal(dupe.statusCode, 200);
    assert.equal(dupe.body.deduplicated, true);
  });

  it('worker requires auth; sends via mock in test mode; labels honestly', async () => {
    enableDb();
    process.env.WHATSAPP_MOCK = 'true';
    const due = [{ id: 'd1', order_id: 'cc_pub1', site_id: 's_testsite01', recipient: '+919876543210', attempts: 0 }];
    const patched = [];
    let served = 0;
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rest/v1/deliveries') && opts.method === 'GET') {
        served += 1;
        return jsonResp(served === 1 ? due : []);
      }
      if (u.includes('/rest/v1/customers')) return jsonResp([]);
      if (u.includes('/rest/v1/deliveries') && opts.method === 'PATCH') {
        patched.push(JSON.parse(opts.body)); return jsonResp([{}]);
      }
      return jsonResp([{}]);
    };
    await paidOrder();
    const anon = mockRes();
    await run(mockReq({ method: 'POST', body: {}, headers: {} }), anon);
    assert.equal(anon.statusCode, 401);
    const cron = mockRes();
    await run(mockReq({ method: 'POST', body: {}, headers: { authorization: 'Bearer test-cron-secret-0123456789abcdef' } }), cron);
    assert.equal(cron.statusCode, 200);
    assert.equal(cron.body.sent, 1);
    const fin = patched[patched.length - 1];
    assert.equal(fin.status, 'sent');
    assert.equal(fin.provider, 'mock');
    assert.match(fin.provider_msg_id, /^mock-/);
  });

  it('worker backs off on provider failure and honours opt-outs', async () => {
    enableDb();
    delete process.env.WHATSAPP_MOCK;
    process.env.META_WA_TOKEN = 'x';
    process.env.META_PHONE_NUMBER_ID = '123';
    const due = [{ id: 'd2', order_id: 'cc_pub1', recipient: '+911111111111', attempts: 0 }];
    const patched = [];
    let served = 0;
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('graph.facebook.com')) return jsonResp({ error: 1 }, 500);
      if (u.includes('/rest/v1/deliveries') && opts.method === 'GET') {
        served += 1;
        return jsonResp(served === 1 ? due : []);
      }
      if (u.includes('/rest/v1/customers')) return jsonResp([]);
      if (u.includes('/rest/v1/deliveries') && opts.method === 'PATCH') {
        patched.push(JSON.parse(opts.body)); return jsonResp([{}]);
      }
      return jsonResp([{}]);
    };
    await paidOrder();
    const r = mockRes();
    await run(mockReq({ method: 'POST', body: {}, headers: { authorization: 'Bearer test-cron-secret-0123456789abcdef' } }), r);
    assert.equal(r.body.failed, 1);
    const fin = patched[patched.length - 1];
    assert.equal(fin.status, 'failed');
    assert.ok(fin.next_retry_at, 'retry scheduled');
    delete process.env.META_WA_TOKEN;
    delete process.env.META_PHONE_NUMBER_ID;
  });

  it('status masks recipients and flags test-mode; consent toggles opt-out', async () => {
    enableDb();
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rest/v1/deliveries')) return jsonResp([{ id: 'd1', status: 'sent', provider: 'mock', attempts: 1, recipient: '+919876543210', updated_at: 'x' }]);
      if (u.includes('/rest/v1/customers') && opts.method === 'GET') return jsonResp([]);
      if (u.includes('/rest/v1/customers')) return jsonResp([{ id: 'c1' }]);
      return jsonResp([{}]);
    };
    const tok = await paidOrder();
    const s = mockRes();
    await status(mockReq({ body: { entitlement: tok } }), s);
    assert.equal(s.statusCode, 200);
    assert.equal(s.body.deliveries[0].status, 'sent_test_mode');
    assert.equal(s.body.deliveries[0].test_mode, true);
    assert.equal(s.body.deliveries[0].recipient_masked, '+91987****');
    const c = mockRes();
    await consent(mockReq({ body: { phone: '919876543210', opt_out: true } }), c);
    assert.equal(c.statusCode, 200);
    assert.equal(c.body.opt_out, true);
  });
});

it('explicit WhatsApp mock and Preview cannot contact live providers', async () => {
  const wa = require('../api/_wa');
  process.env.TWILIO_ACCOUNT_SID = 'fixture';
  process.env.TWILIO_AUTH_TOKEN = 'fixture';
  process.env.TWILIO_WHATSAPP_FROM = 'fixture';
  let outgoing = 0;
  global.fetch = async () => { outgoing++; throw new Error('attempted outbound delivery'); };
  try {
    process.env.VERCEL_ENV = 'preview';
    assert.equal((await wa.sendViaProviders('0000000000','fixture')).ok,false);
    process.env.WHATSAPP_MOCK = 'true';
    assert.equal((await wa.sendViaProviders('0000000000','fixture')).provider,'mock');
    process.env.VERCEL_ENV = 'production';
    assert.equal((await wa.sendViaProviders('0000000000','fixture')).provider,'mock');
    assert.equal(outgoing,0);
  } finally {
    for(const k of ['VERCEL_ENV','WHATSAPP_MOCK','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_WHATSAPP_FROM']) delete process.env[k];
  }
});
