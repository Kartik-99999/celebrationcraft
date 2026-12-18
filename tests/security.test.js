// tests/security.test.js — P0 security regression tests (node --test, zero deps).
// Run: npm test
'use strict';

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// Test-only env (never real secrets)
process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD_HASH = crypto.createHash('sha256').update('test-pass-123', 'utf8').digest('hex');
process.env.ADMIN_SESSION_SECRET = 'test-secret-that-is-long-enough-0123456789';
process.env.RAZORPAY_KEY_ID = 'rzp_test_xxxx';
process.env.RAZORPAY_KEY_SECRET = 'testsecretkey';
process.env.ALLOWED_ORIGINS = 'https://celebrationcraft.in,https://www.celebrationcraft.in';

const lib = require('../api/_lib');

// Minimal Vercel-style req/res mocks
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

describe('(1) no hardcoded admin creds — env-based server auth', () => {
  it('admin.html contains no hardcoded credentials', () => {
    const html = read('admin.html');
    assert.ok(!html.includes('const ADMIN_PASS'), 'hardcoded ADMIN_PASS still present');
    assert.ok(!html.includes('ADMIN_PASS ='), 'hardcoded ADMIN_PASS still present');
    assert.ok(!html.includes('celebrate@' + '123'), 'hardcoded password still present');
    assert.ok(!html.includes('Default: <strong>'), 'credential hint still present');
    assert.ok(!html.includes("auth === 'true'"), 'client-only flag gate still present');
    assert.ok(html.includes('/api/admin-login'), 'must call server login');
    assert.ok(html.includes('/api/admin-verify'), 'must verify session server-side');
  });

  it('admin-login accepts correct creds, rejects wrong ones with generic message', async () => {
    const login = require('../api/admin-login');
    const okReq = mockReq({ body: { username: 'admin', password: 'test-pass-123' }, ip: '10.0.0.1' });
    const okRes = mockRes();
    await login(okReq, okRes);
    assert.equal(okRes.statusCode, 200);
    assert.ok(okRes.body.token, 'token issued');

    const badReq = mockReq({ body: { username: 'admin', password: 'wrong' }, ip: '10.0.0.2' });
    const badRes = mockRes();
    await login(badReq, badRes);
    assert.equal(badRes.statusCode, 401);
    assert.equal(badRes.body.error, 'Invalid credentials.');

    // Token verifies; forged token does not
    assert.equal(lib.verifyAdminToken(okRes.body.token), true);
    assert.equal(lib.verifyAdminToken('forged.token'), false);
    assert.equal(lib.verifyAdminToken('true'), false);
  });

  it('no secrets committed to repo', () => {
    for (const f of ['admin.html', 'checkout.html', 'api/_lib.js', 'api/create-order.js', 'api/verify-payment.js', 'api/send-whatsapp.js', 'api/admin-login.js']) {
      const c = read(f);
      assert.ok(!c.includes('celebrate@' + '123'), `${f} leaks password`);
      // No key-shaped literals at all (historical keys are caught by shape, not by value).
      assert.ok(!/rzp_(test|live)_[A-Za-z0-9]{6,}/.test(c), `${f} leaks key-shaped secret`);
    }
    // .env.example holds placeholders only — no real secret values
    assert.ok(!read('.env.example').includes('celebrate@' + '123'), '.env.example leaks password');
    assert.ok(!read('checkout.html').includes('rzp_test_'), 'test key in checkout.html');
  });
});

describe('(2) server-side authz for admin/payment/WhatsApp endpoints', () => {
  it('send-whatsapp rejects unauthenticated calls', async () => {
    const wa = require('../api/send-whatsapp');
    const res = mockRes();
    await wa(mockReq({ body: { to: '919876543210', order_id: 'order_x' }, ip: '10.0.1.1' }), res);
    assert.equal(res.statusCode, 401);
  });

  it('send-whatsapp accepts valid admin token (falls back to wa.me URL w/o provider)', async () => {
    const wa = require('../api/send-whatsapp');
    const token = lib.mintAdminToken();
    const res = mockRes();
    await wa(mockReq({
      body: { to: '+91 98765 43210', order_id: 'order_abc123', customer_name: 'Test', template_name: 'T', site_url: 'https://celebrationcraft.in/site/order_abc123' },
      headers: { authorization: 'Bearer ' + token }, ip: '10.0.1.2',
    }), res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.fallback_url.startsWith('https://wa.me/919876543210'), 'sanitized wa.me URL');
  });

  it('send-whatsapp rejects off-domain site_url', async () => {
    const wa = require('../api/send-whatsapp');
    const token = lib.mintAdminToken();
    const res = mockRes();
    await wa(mockReq({
      body: { to: '919876543210', order_id: 'order_x', site_url: 'https://evil.example/pwn' },
      headers: { authorization: 'Bearer ' + token }, ip: '10.0.1.3',
    }), res);
    assert.equal(res.statusCode, 400);
  });

  it('verify-payment rejects bad signature, accepts valid HMAC for repeat recovery on the same recorded order', async () => {
    const verify = require('../api/verify-payment');
    const orderId = 'order_ABC123xyz';
    const payId = 'pay_XYZ789abc';
    const store = require('../api/_orders');
    process.env.ORDERS_FILE = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cc-verifies-')), 'orders.json');
    store._resetCache();
    await store.create({id:'cc_signature_fixture',rzp_order_id:orderId,status:'created',mode:'test',amount_paise:10000});
    const bad = mockRes();
    await verify(mockReq({
      body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: '0'.repeat(64) },
      ip: '10.0.2.1',
    }), bad);
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.verified, false);

    // Stub Razorpay order + payment fetches (strict reconciliation needs both)
    const realFetch = global.fetch;
    global.fetch = async (url) => {
      if (String(url).includes('/payments/')) {
        return { ok: true, json: async () => ({ id: payId, order_id: orderId, amount: 10000, currency: 'INR', status: 'captured' }) };
      }
      return { ok: true, json: async () => ({ id: orderId, amount: 10000, amount_paid: 10000, currency: 'INR', status: 'paid' }) };
    };
    try {
      const sig = crypto.createHmac('sha256', 'testsecretkey').update(`${orderId}|${payId}`).digest('hex');
      const first = mockRes();
      await verify(mockReq({ body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sig }, ip: '10.0.2.2' }), first);
      assert.equal(first.statusCode, 200);
      assert.equal(first.body.verified, true);

      const replay = mockRes();
      await verify(mockReq({ body: { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sig }, ip: '10.0.2.3' }), replay);
      assert.equal(replay.statusCode, 200);
      assert.equal(replay.body.payment_id, payId);
    } finally {
      global.fetch = realFetch;
    }
  });
});

describe('(3) input schema validation + server price authority', () => {
  it('create-order rejects unknown template / bad coupon / price mismatch without hitting Razorpay', async () => {
    const create = require('../api/create-order');
    const t1 = mockRes();
    await create(mockReq({ body: { templateFile: 'nope.html' }, ip: '10.0.3.1' }), t1);
    assert.equal(t1.statusCode, 400);

    const t2 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon: 'HAXX' }, ip: '10.0.3.2' }), t2);
    assert.equal(t2.statusCode, 400);

    const t3 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon: '', amount_expected: 1 }, ip: '10.0.3.3' }), t3);
    assert.equal(t3.statusCode, 400);

    // WELCOME100 on Rs100 → total Rs 0: signed free-claim path, never amount=0 to Razorpay
    const t4 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon: 'WELCOME100' }, ip: '10.0.3.4' }), t4);
    assert.equal(t4.statusCode, 200);
    assert.equal(t4.body.free, true);
    assert.ok(t4.body.claim_token, 'free-claim token issued');

    // CELEBRATE50 on Rs100 → Rs 50: non-zero below minimum, still rejected
    const t5 = mockRes();
    await create(mockReq({ body: { templateFile: 't1-luxury-birthday.html', coupon: 'CELEBRATE50' }, ip: '10.0.3.5' }), t5);
    assert.equal(t5.statusCode, 400);
  });

  it('pricing math is server-side and correct', () => {
    assert.equal(lib.basePriceFor('t1-luxury-birthday.html'), 100);
    assert.equal(lib.basePriceFor('custom'), 500);
    assert.equal(lib.basePriceFor('evil.html'), null);
    assert.deepEqual(lib.discountFor('CELEBRATE50', 100), { code: 'CELEBRATE50', discount: 50 });
    assert.deepEqual(lib.discountFor('first21', 100), { code: 'FIRST21', discount: 21 });
    assert.ok(lib.discountFor('NOPE', 100).error);
  });

  it('checkout has no client-minted paid state', () => {
    const html = read('checkout.html');
    assert.ok(!html.includes("'VERIFIED'"), 'VERIFIED fallback present');
    assert.ok(!html.includes("ORD' + Date.now()") && !html.includes('ORD" + Date.now()'), 'client-minted order id');
    assert.ok(!html.includes('client-side mode'), 'silent fallback present');
    assert.ok(html.includes('/api/verify-payment'), 'must verify server-side');
    assert.ok(html.includes('verifyAndComplete'), 'verify gate missing');
  });
});

describe('(4) context-aware output escaping', () => {
  it('lib.escHtml neutralizes XSS payload', () => {
    const out = lib.escHtml('<img src=x onerror=alert(1)>');
    assert.ok(!out.includes('<img'), out);
    assert.ok(out.includes('&lt;img'));
  });

  it('all dynamic pages define escapers and interpolate safely', () => {
    for (const f of ['admin.html', 'checkout.html', 'customize.html', 'app.html']) {
      assert.ok(read(f).includes('function esc('), `${f} missing esc()`);
    }
    assert.ok(read('generator.html').includes('escHtmlGen'), 'generator missing escaper');
    // No remaining inline onclick with interpolated order fields
    for (const f of ['admin.html', 'app.html']) {
      const c = read(f);
      assert.ok(!c.includes("sendWA('${o.id}'"), `${f}: quote-breakout onclick`);
      assert.ok(!c.includes('sendWA(\\u0027'), `${f}: quote-breakout onclick`);
    }
    // Success box + WA list escaped
    assert.ok(read('checkout.html').includes('${esc(order.customer_name'), 'success box unescaped');
    assert.ok(read('admin.html').includes('${esc(o.name)}'), 'admin rows unescaped');
  });
});

describe('(5) sandboxed preview iframe', () => {
  it('generator preview iframe is sandboxed without allow-same-origin', () => {
    const html = read('generator.html');
    assert.ok(html.includes("setAttribute('sandbox','allow-scripts')"), 'sandbox missing');
    assert.ok(!html.includes('allow-same-origin'), 'allow-same-origin must not be set');
    assert.ok(html.includes('await generateSiteHTML(); showSuccess()'), 'generate/show race not fixed');
  });
});

describe('(6) rate limits on APIs', () => {
  it('in-memory limiter trips after max hits', () => {
    for (let i = 0; i < 5; i++) {
      assert.equal(lib.rateLimit('test:rl', 5, 60000).ok, true);
    }
    assert.equal(lib.rateLimit('test:rl', 5, 60000).ok, false);
  });

  it('every API enforces a rate limit', () => {
    for (const f of ['api/create-order.js', 'api/verify-payment.js', 'api/send-whatsapp.js', 'api/admin-login.js', 'api/admin-verify.js']) {
      assert.ok(read(f).includes('enforceRateLimit'), `${f} missing rate limit`);
    }
  });

  it('login endpoint returns 429 after 5 attempts from one IP', async () => {
    const login = require('../api/admin-login');
    let last = null;
    for (let i = 0; i < 6; i++) {
      const res = mockRes();
      await login(mockReq({ body: { username: 'admin', password: 'wrong' }, ip: '10.9.9.9' }), res);
      last = res;
    }
    assert.equal(last.statusCode, 429);
  });
});

describe('(7) no card PAN/expiry/CVV collection', () => {
  it('checkout collects no card fields', () => {
    const html = read('checkout.html');
    for (const token of ['f-card-num', 'f-card-exp', 'f-card-cvv', 'f-card-name', 'formatCard', 'formatExpiry', "setPayTab('card'"] ) {
      assert.ok(!html.includes(token), `card collection remnant: ${token}`);
    }
    assert.ok(html.includes('NEVER collected here'), 'PCI note missing');
  });
});

describe('(8) CSV injection defence', () => {
  it('lib.csvCell quotes + neutralizes formulas', () => {
    assert.equal(lib.csvCell('=cmd|evil'), '"\'=cmd|evil"');
    assert.ok(lib.csvCell('=1+1').startsWith('"\'='));
    assert.ok(lib.csvCell('+2').startsWith('"\''));
    assert.ok(lib.csvCell('-3').startsWith('"\''));
    assert.ok(lib.csvCell('@x').startsWith('"\''));
    assert.equal(lib.csvCell('a"b,c'), '"a""b,c"');
    assert.equal(lib.csvCell('plain'), '"plain"');
  });

  it('admin export uses quoting + neutralization', () => {
    const html = read('admin.html');
    assert.ok(html.includes('function csvCell'), 'csvCell missing in admin.html');
    assert.ok(html.includes('.map(csvCell).join'), 'export not using csvCell');
  });
});

describe('(9) generic prod error responses', () => {
  it('APIs never echo err.message to clients', () => {
    for (const f of ['api/create-order.js', 'api/verify-payment.js', 'api/send-whatsapp.js', 'api/admin-login.js']) {
      const c = read(f);
      assert.ok(!c.includes('err.message }') && !c.includes('error: err.message') && !c.includes('detail: err.message') && !c.includes('detail, err.message'), `${f} leaks err.message`);
      assert.ok(!c.includes('detail: err.message'), `${f} leaks detail`);
    }
    assert.ok(!read('api/create-order.js').includes('detail:'), 'detail field leaks internals');
  });

  it('checkout shows generic gateway errors', () => {
    assert.ok(!read('checkout.html').includes("e.message, 'error'"), 'raw exception in toast');
  });
});

describe('(10) security headers', () => {
  it('vercel.json sets CSP/HSTS/nosniff and no wildcard CORS', () => {
    const raw = read('vercel.json');
    const cfg = JSON.parse(raw);
    const all = cfg.headers.flatMap((h) => h.headers.map((x) => x.key));
    for (const k of ['Content-Security-Policy', 'Strict-Transport-Security', 'X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Permissions-Policy']) {
      assert.ok(all.includes(k), `missing header ${k}`);
    }
    assert.ok(!raw.includes('"*"'), 'wildcard CORS still present');
    const csp = cfg.headers.flatMap((h) => h.headers).find((x) => x.key === 'Content-Security-Policy').value;
    assert.ok(csp.includes('frame-ancestors'), 'CSP missing frame-ancestors');
    assert.ok(csp.includes('https://checkout.razorpay.com'), 'CSP must allow Razorpay');
  });

  it('API CORS is allowlisted, never *', () => {
    for (const f of ['api/create-order.js', 'api/verify-payment.js', 'api/send-whatsapp.js']) {
      assert.ok(!read(f).includes("'*'"), `${f} has wildcard CORS`);
    }
    assert.equal(lib.allowedOrigin({ headers: { origin: 'https://evil.example' } }), 'https://celebrationcraft.in');
    assert.equal(lib.allowedOrigin({ headers: { origin: 'https://www.celebrationcraft.in' } }), 'https://www.celebrationcraft.in');
  });
});

describe('templates + branding preserved', () => {
  it('all 28 templates still exist and are registered server-side', () => {
    const files = fs.readdirSync(path.join(ROOT, 'templates')).filter((f) => f.endsWith('.html'));
    assert.equal(files.length, 28);
    for (const f of files) assert.ok(lib.TEMPLATE_FILES.has(f), `${f} not in server catalog`);
  });
});
