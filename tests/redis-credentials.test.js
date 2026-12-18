'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(name, env, mocks = {}) {
  const file = path.join(__dirname, '..', 'api', name);
  const module = { exports: {} };
  const known = { require: id => Object.hasOwn(mocks, id) ? mocks[id] : require(id),
    module, console: { error() {} }, process: { env }, fetch: mocks.fetch, URL, Buffer };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), known, { filename: file });
  return module.exports;
}

const legacy = { UPSTASH_REDIS_REST_URL: 'https://explicit.example.test/', UPSTASH_REDIS_REST_TOKEN: 'explicit-fixture' };
const alias = { KV_REST_API_URL: 'https://alias.example.test///', KV_REST_API_TOKEN: 'alias-fixture' };
const publicPair = { KV_REST_API_URL: alias.KV_REST_API_URL, KV_REST_API_READ_ONLY_TOKEN: 'readonly-fixture' };

test('Redis resolver prefers complete explicit pairs, never mixes pairs, ignores read-only token', () => {
  const cfg = load('_lib.js', {}).redisRestConfig;
  assert.equal(cfg({ ...alias, ...legacy }).url, 'https://explicit.example.test');
  assert.equal(cfg({ ...alias, ...legacy }).token, legacy.UPSTASH_REDIS_REST_TOKEN);
  assert.equal(cfg(alias).url, 'https://alias.example.test');
  assert.equal(cfg({ ...alias, UPSTASH_REDIS_REST_TOKEN: 'unpaired' }).token, alias.KV_REST_API_TOKEN);
  assert.equal(cfg({ UPSTASH_REDIS_REST_URL: legacy.UPSTASH_REDIS_REST_URL, KV_REST_API_TOKEN: alias.KV_REST_API_TOKEN }), null);
  assert.equal(cfg({ UPSTASH_REDIS_REST_TOKEN: legacy.UPSTASH_REDIS_REST_TOKEN, KV_REST_API_URL: alias.KV_REST_API_URL }), null);
  assert.equal(cfg(publicPair), null);
  assert.equal(cfg({ ...alias, KV_REST_API_TOKEN: ' ' }), null);
});

test('Preview Redis aliases persist orders and use distributed rate limits without Supabase', async () => {
  const env = { ...alias, VERCEL_ENV: 'preview', NODE_ENV: 'production' };
  const values = new Map();
  const calls = [];
  const fetch = async (url, opts) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://alias.example.test');
    assert.equal(opts.headers.Authorization, 'Bearer alias-fixture');
    const [cmd, key, value] = pathname.slice(1).split('/');
    calls.push(cmd);
    if (cmd === 'SET') values.set(key, value);
    const result = cmd === 'GET' ? values.get(key) : cmd === 'INCR' ? 1 : 'OK';
    return { ok: true, json: async () => ({ result }) };
  };
  const lib = load('_lib.js', env, { fetch });
  const store = load('_orders.js', env, { './_lib': lib, './_db': { dbEnabled: () => false, mirrorOrder: async () => {} }, fetch });
  assert.equal(store.storeMode(), 'upstash');
  assert.equal(store.requireDurableStore({}), true);
  await store.create({ id: 'qa-alias-order', status: 'created' });
  store._resetCache();
  assert.equal((await store.findById('qa-alias-order')).id, 'qa-alias-order');
  assert.equal((await lib.rateLimitGlobal('preview-alias', 5, 1000)).distributed, true);
  assert.deepEqual(calls, ['SET', 'GET', 'INCR', 'EXPIRE']);
});

test('read-only aliases cannot make Preview payment storage look durable', async () => {
  const env = { ...publicPair, VERCEL_ENV: 'preview', NODE_ENV: 'production', ORDERS_BACKEND: 'upstash' };
  const fetch = async () => { throw new Error('unexpected network access'); };
  const lib = load('_lib.js', env, { fetch });
  const store = load('_orders.js', env, { './_lib': lib, './_db': { dbEnabled: () => false }, fetch });
  const res = { code: 0, status(code) { this.code = code; return this; }, json() { return this; } };
  assert.equal(store.useUpstash(), false);
  assert.equal(store.requireDurableStore(res), false);
  assert.equal(res.code, 503);
  assert.equal((await lib.rateLimitGlobal('preview-readonly', 5, 1000)).distributed, false);
});

test('admin health reports Redis configuration using the same writable resolver', async () => {
  for (const [env, expected] of [[alias, true], [publicPair, false]]) {
    const source = load('_lib.js', env);
    const admin = load('admin-data.js', env, {
      './_lib': { ...source, setCors() {}, requireAdmin: () => true, enforceRateLimit: async () => true },
      './_db': { dbEnabled: () => true, audit: async () => {} },
    });
    const req = { method: 'GET', query: { section: 'health' } };
    const res = { status(code) { assert.equal(code, 200); return this; }, json(value) { this.payload = value; return this; } };
    await admin(req, res);
    assert.equal(res.payload.data.upstash, expected);
  }
});

test('Redis compare-and-set protects later refund state from a stale paid transition', async () => {
  const env = { ...alias, VERCEL_ENV: 'preview', NODE_ENV: 'production' };
  const states = new Map();
  const fetch = async (url, opts) => {
    if (opts.method === 'POST') {
      const [cmd, , keyCount, key, snapshot, next] = JSON.parse(opts.body);
      assert.equal(cmd, 'EVAL'); assert.equal(keyCount, 1);
      // Model a successful refund transition racing between GET and CAS.
      states.set(key, JSON.stringify({ ...JSON.parse(states.get(key)), status: 'refunded' }));
      const matches = states.get(key) === snapshot;
      if (matches) states.set(key, next);
      return { ok: true, json: async () => ({ result: matches ? 1 : 0 }) };
    }
    const [cmd, key, value] = new URL(url).pathname.slice(1).split('/');
    if (cmd === 'SET') states.set(key, decodeURIComponent(value));
    return { ok: true, json: async () => ({ result: cmd === 'GET' ? states.get(key) : 'OK' }) };
  };
  const lib = load('_lib.js', env, { fetch });
  const store = load('_orders.js', env, { './_lib': lib, './_db': { dbEnabled: () => false, mirrorOrder: async () => {} }, fetch });
  await store.create({ id: 'cc_cas_test', status: 'created' });
  assert.equal(await store.update('cc_cas_test', { status: 'paid' }, 'verified_paid', ['created']), null);
  assert.equal((await store.findById('cc_cas_test')).status, 'refunded');
});

test('Redis order creation allows only one holder and compares ownership on release', async () => {
  const env = {...alias, VERCEL_ENV:'preview', NODE_ENV:'production'};
  const held = new Map();
  const fetch = async (_url, opts) => {
    const [op,a,b,c,d,e] = JSON.parse(opts.body);
    let result = null;
    if (op==='SET') {
      assert.deepEqual([c,d,e],['NX','EX',120]);
      if(!held.has(a)){ held.set(a,b); result='OK'; }
    } else {
      assert.equal(op,'EVAL');
      if(held.get(c)===d){ held.delete(c); result=1; } else result=0;
    }
    return {ok:true,json:async()=>({result})};
  };
  const lib = load('_lib.js', env, {fetch});
  const store = load('_orders.js', env, { './_lib':lib, './_db':{dbEnabled:()=>false},fetch });
  const first = await store.reserveCreation('fixture');
  assert.equal(typeof first,'function');
  assert.equal(await store.reserveCreation('fixture'),null);
  held.set('cc:creating:fixture','replacement-holder');
  await first();
  assert.equal(held.get('cc:creating:fixture'),'replacement-holder');
  held.clear();
  const next = await store.reserveCreation('fixture');
  await next();
  assert.equal(held.size,0);
});
