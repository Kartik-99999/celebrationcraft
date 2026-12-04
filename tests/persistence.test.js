// tests/persistence.test.js — P2 durable-store tests (node --test, zero deps).
// Fake in-memory PostgREST with real uniqueness enforcement proves atomicity,
// idempotent replay, production fail-closed, and multi-instance consistency.
'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
process.env.RAZORPAY_KEY_ID = 'rzp_test_xxxx';
process.env.RAZORPAY_KEY_SECRET = 'testsecretkey';
process.env.ENTITLEMENT_SECRET = 'test-entitlement-secret-0123456789abcdef';

const store = require('../api/_orders');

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

// ── Fake PostgREST: unique constraints enforced, shared across "instances" ──
function makeFakeDb() {
  const tables = { orders: new Map(), payments: new Map(), webhook_events: new Map() };
  const uniques = { orders: ['id', 'rzp_order_id', 'idempotency_key'], payments: ['rzp_payment_id'], webhook_events: ['event_id'] };
  function resp(obj, status = 200) {
    return { ok: status < 300, status, text: async () => JSON.stringify(obj), headers: { get: () => null } };
  }
  function match(row, filters) {
    for (const f of filters) {
      const m = f.match(/^([^=]+)=eq\.(.*)$/);
      if (!m) continue;
      if (String(row[m[1]] ?? '') !== decodeURIComponent(m[2])) return false;
    }
    return true;
  }
  async function fetch(url, opts = {}) {
    const u = String(url);
    const path = u.split('?')[0];
    const query = (u.split('?')[1] || '').split('&').filter(Boolean);
    const table = path.split('/rest/v1/')[1];
    const T = tables[table];
    if (!T) return resp({ error: 'no table' }, 404);
    const method = opts.method || 'GET';
    if (method === 'GET') {
      const filters = query.filter((q) => !q.startsWith('select=') && !q.startsWith('order=') && !q.startsWith('limit=') && !q.startsWith('offset='));
      const lim = query.find((q) => q.startsWith('limit=')) ? Number(query.find((q) => q.startsWith('limit=')).slice(6)) : 100;
      return resp([...T.values()].filter((r) => match(r, filters)).slice(0, lim));
    }
    if (method === 'POST') {
      const row = JSON.parse(opts.body);
      const isUpsert = (opts.headers && opts.headers.Prefer || '').includes('merge-duplicates');
      for (const col of uniques[table]) {
        const v = row[col];
        if (v === null || v === undefined || v === '') continue;
        const clash = [...T.values()].find((r) => String(r[col]) === String(v));
        if (clash) {
          if (isUpsert) {
            const merged = { ...clash, ...row };
            T.set(clash.__pk, merged);
            return resp([merged]);
          }
          return resp({ code: '23505', message: 'duplicate key' }, 409);
        }
      }
      const pk = row.id || row.rzp_payment_id || row.event_id || `gen_${T.size}`;
      T.set(pk, { ...row, __pk: pk });
      return resp([{ ...row }]);
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(opts.body);
      const filters = query.filter((q) => !q.startsWith('select='));
      const out = [];
      for (const [pk, r] of T) {
        if (match(r, filters)) { T.set(pk, { ...r, ...patch }); out.push(T.get(pk)); }
      }
      return resp(out);
    }
    return resp({ error: 'method' }, 405);
  }
  return { tables, fetch };
}

let realFetch;
let fake;
beforeEach(() => {
  realFetch = global.fetch;
  fake = makeFakeDb();
  global.fetch = fake.fetch;
  process.env.SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'svc';
  delete process.env.UPSTASH_REDIS_REST_URL;
});
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_KEY;
  process.env.NODE_ENV = 'test';
});

const orderRec = (id, idem) => ({
  id, rzp_order_id: `order_${id}`, payment_id: '', status: 'created',
  method: 'razorpay', amount_rs: 100, template: 't1-luxury-birthday.html',
  coupon: '', customer_name: 'A', occasion: 'birthday', mode: 'test',
  idempotency_key: idem || '', response: { order_id: `order_${id}` },
});

describe('(PG1) Postgres is authoritative when configured', () => {
  it('round-trip: create/find/update/claim/events via store interface', async () => {
    assert.equal(store.storeMode(), 'pg');
    await store.create(orderRec('cc_pg1', 'idem-1'));
    assert.equal((await store.findById('cc_pg1')).amount_rs, 100);
    assert.equal((await store.findByRzpOrderId('order_cc_pg1')).id, 'cc_pg1');
    assert.equal((await store.findByIdempotencyKey('idem-1')).id, 'cc_pg1');
    assert.equal(await store.claimPaymentId('pay_pg1', 'cc_pg1'), true);
    assert.equal(await store.claimPaymentId('pay_pg1', 'cc_other'), false);
    assert.equal((await store.findByPaymentId('pay_pg1')).id, 'cc_pg1');
    await store.update('cc_pg1', { status: 'paid', payment_id: 'pay_pg1' }, 'paid');
    assert.equal((await store.findById('cc_pg1')).status, 'paid');
    assert.equal(await store.isEventSeen('evt-1'), false);
    await store.markEventSeen('evt-1');
    await store.markEventSeen('evt-1'); // concurrent redelivery: no error
    assert.equal(await store.isEventSeen('evt-1'), true);
    assert.equal(fake.tables.webhook_events.size, 1);
  });

  it('concurrent creates with one idempotency key: single winner, loser replays', async () => {
    const a = store.create(orderRec('cc_raceA', 'idem-race'));
    const b = store.create(orderRec('cc_raceB', 'idem-race'));
    const results = await Promise.allSettled([a, b]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.equal(lost[0].reason.code, 'ORDER_CONFLICT');
    assert.equal(lost[0].reason.conflictRecord.id, won[0].value.id);
    assert.equal(fake.tables.orders.size, 1, 'exactly one order row');
  });

  it('concurrent payment claims: UNIQUE decides one winner', async () => {
    await store.create(orderRec('cc_c1', 'i-c1'));
    await store.create(orderRec('cc_c2', 'i-c2'));
    const [r1, r2] = await Promise.all([
      store.claimPaymentId('pay_race', 'cc_c1'),
      store.claimPaymentId('pay_race', 'cc_c2'),
    ]);
    assert.equal([r1, r2].filter(Boolean).length, 1, 'exactly one claim wins');
    assert.equal(fake.tables.payments.size, 1);
  });

  it('multi-instance: separate module states share one truth', async () => {
    await store.create(orderRec('cc_mi', 'i-mi'));
    // Simulate a second serverless instance: same backend, fresh memory.
    store._resetCache();
    delete require.cache[require.resolve('../api/_orders')];
    const store2 = require('../api/_orders');
    assert.equal(store2.storeMode(), 'pg');
    assert.equal((await store2.findByIdempotencyKey('i-mi')).id, 'cc_mi');
    assert.equal(await store2.claimPaymentId('pay_mi', 'cc_mi'), true);
    assert.equal(await store.findByPaymentId('pay_mi').then((r) => r.id), 'cc_mi');
  });
});

describe('(PG2) fail-closed behaviour', () => {
  it('storage outage: endpoints error, never grant paid rights', async () => {
    global.fetch = async () => { throw new Error('db down'); };
    const createOrder = require('../api/create-order');
    const res = mockRes();
    await createOrder(mockReq({ body: { template: 't1-luxury-birthday.html' }, ip: '10.9.9.1' }), res);
    assert.equal(res.statusCode, 500);
    assert.ok(!res.body.order_id && !res.body.free, 'no order minted on outage');
    await assert.rejects(store.findById('cc_x'), 'reads surface the outage');
  });

  it('production without durable store: 503 on all payment endpoints', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_KEY;
    process.env.RAZORPAY_KEY_ID = 'rzp_live_xxxx';
    process.env.RAZORPAY_KEY_SECRET = 'live-secret';
    assert.equal(store.storeMode(), 'file');
    const createOrder = require('../api/create-order');
    const r1 = mockRes();
    await createOrder(mockReq({ body: { template: 't1-luxury-birthday.html' }, ip: '10.9.9.2' }), r1);
    assert.equal(r1.statusCode, 503);
    const orderStatus = require('../api/order-status');
    const r2 = mockRes();
    await orderStatus(mockReq({ body: {} }), r2);
    assert.equal(r2.statusCode, 503);
    assert.ok(r2.body.paid !== true, 'gate never answers paid when blind');
    process.env.RAZORPAY_KEY_ID = 'rzp_test_xxxx';
    process.env.RAZORPAY_KEY_SECRET = 'testsecretkey';
  });

  it('dev/test keep file backend (no Supabase required locally)', async () => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_KEY;
    assert.equal(store.storeMode(), 'file');
    assert.equal(store.requireDurableStore(mockRes()), true, 'non-prod allows file');
  });
});
