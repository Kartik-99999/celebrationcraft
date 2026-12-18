'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { URL } = require('node:url');
const { Readable } = require('node:stream');
const { createHmac } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

function loadEntrypoint(name, requireMock) {
  const source = fs.readFileSync(path.join(root, 'api', name), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(source, { module, require: requireMock, URL, Buffer, process: { env: {} }, console });
  return module.exports;
}

function response() {
  return {
    code: 200,
    payload: null,
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; return this; },
    end() { return this; },
  };
}

test('Vercel config reaches all public endpoints with at most 12 exact physical functions', () => {
  assert.match(execFileSync(process.execPath, ['scripts/check-routes.js'], { cwd: root, encoding: 'utf8' }), /20 public endpoints, 4 deployed functions/);
});

test('gateway routes every listed handler without changing method, body, headers or response', async () => {
  const requested = [];
  const gateway = loadEntrypoint('_gateway.js', name => (req, res) => {
    requested.push({ name, req, res });
    return res.status(202).json({ accepted: true });
  });
  const dedicated = new Set(['photo.js', 'razorpay-webhook.js', 'site.js']);
  const batched = fs.readdirSync(path.join(root, 'api')).filter(name => name.endsWith('.js') && !name.startsWith('_') && !dedicated.has(name));
  for (const method of ['GET', 'POST', 'OPTIONS']) {
    for (const file of batched) {
      const endpoint = file.slice(0, -3);
      const res = response();
      const body = { marker: 'local test' };
      const headers = { accept: 'application/json' };
      const req = { method, url: '/api/_gateway.js?__cc_dispatch=' + endpoint + '&section=health', query: { __cc_dispatch: endpoint, section: 'health' }, body, headers };
      await gateway(req, res);
      const received = requested.pop();
      assert.equal(received.name, './' + file);
      assert.equal(received.req, req);
      assert.equal(received.res, res);
      assert.equal(req.method, method);
      assert.equal(req.body, body);
      assert.equal(req.headers, headers);
      assert.equal(req.url, '/api/_gateway.js?section=health');
      assert.deepEqual(Object.entries(req.query), [['section', 'health']]);
      assert.equal(res.code, 202);
    }
  }
  assert.equal(requested.length, 0);
});

test('gateway rejects unknown and ambiguous dispatch; original public path is authoritative', async () => {
  let last = null;
  const gateway = loadEntrypoint('_gateway.js', name => (req, res) => { last = name; return res.status(202).end(); });
  const res = response();
  await gateway({ url: '/api/admin-data.js?section=orders', query: { section: 'orders' } }, res);
  assert.equal(last, './admin-data.js');
  assert.equal(res.code, 202);
  for (const req of [
    { url: '/api/admin-data?__cc_dispatch=delivery-run' },
    { url: '/api/_gateway.js?__cc_dispatch=constructor' },
    { url: '/api/_gateway.js?__cc_dispatch=admin-data&__cc_dispatch=delivery-run' },
    { url: '/api/_gateway.js', query: { __cc_dispatch: ['admin-data', 'delivery-run'] } },
    { url: '/api/_gateway.js?__cc_dispatch=admin-data', query: { __cc_dispatch: 'delivery-run' } },
    { url: '/api/_gateway.js', query: Object.create({ __cc_dispatch: 'admin-data' }) },
    { url: '/api/_gateway.js?__cc_dispatch=razorpay-webhook' },
    { url: '/api/_gateway.js' },
    { url: '/api/does-not-exist?__cc_dispatch=admin-data' },
  ]) {
    last = null;
    const rejected = response();
    await gateway(req, rejected);
    assert.equal(rejected.code, 404, req.url);
    assert.equal(last, null);
  }
});

test('dedicated webhook checks exact streamed UTF-8 bytes', async () => {
  const raw = Buffer.from('{\n  "event": "local.testing", "payload": { "message": " café " }\n}\n', 'utf8');
  const mac = bytes => createHmac('sha256', 'local-fixture-only').update(bytes).digest('hex');
  let verified = null;
  const webhook = loadEntrypoint('razorpay-webhook.js', name => {
    if (name === 'node:crypto') return { createHash: require('node:crypto').createHash };
    if (name === './_orders') return {
      requireDurableStore: () => true, isEventSeen: async () => false, markEventSeen: async () => {},
    };
    assert.equal(name, './_lib');
    return { setCors: () => {},
      enforceRateLimit: async () => true,
      fail: (res, code, error) => res.status(code).json({ error }),
      verifyWebhookSignature: (bytes, signature) => { verified = bytes; return mac(bytes) === signature; },
      isStr: (s, max) => typeof s === 'string' && s.length <= max,
    };
  });
  assert.equal(webhook.config.api.bodyParser, false);
  for (const valid of [true, false]) {
    const split = raw.indexOf(Buffer.from('é')) + 1;
    const req = Readable.from([raw.subarray(0, split), raw.subarray(split)]);
    req.method = 'POST';
    req.headers = { 'x-razorpay-signature': mac(valid ? raw : Buffer.from(raw.toString('utf8').trim())) };
    const res = response();
    await webhook(req, res);
    assert.deepEqual(verified, raw);
    assert.equal(res.code, valid ? 200 : 401);
  }
});
