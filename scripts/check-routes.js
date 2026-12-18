// scripts/check-routes.js — deployment-config regression check (no deps).
// Validates vercel.json the way Vercel documents legacy routes: every src
// must compile, and key paths must resolve to the expected destinations.
// Complements (does not replace) the real @vercel/node bundling proof.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

const failures = [];
const gatewayFile = fs.readFileSync(path.join(ROOT, 'api/_gateway.js'), 'utf8');
const functions = v.builds.filter((build) => build.use === '@vercel/node').map((build) => build.src);
const ok = (cond, msg) => { if (!cond) failures.push(msg); };

ok(Array.isArray(v.routes) && v.routes.length > 0, 'no routes defined');
ok(functions.length === 4 && functions.length <= 12, 'expected four exact function entries within the 12-function Hobby limit');
ok(new Set(functions).size === functions.length && functions.every((src) => /^api\/[a-z_-]+\.js$/.test(src) && fs.existsSync(path.join(ROOT, src))), 'entrypoint missing, duplicated or uses a broad glob');
ok(Array.isArray(v.builds) && v.builds.some((b) => String(b.src).includes('assets/')), 'no assets build');
ok(typeof v.installCommand === 'string' && v.installCommand.includes('--omit=dev'), 'installCommand must omit dev deps');

const compiled = v.routes.map((r) => {
  try {
    // Vercel legacy routes use exact-match semantics (anchored ^...$).
    return { ...r, re: new RegExp(`^(?:${r.src})$`) };
  } catch (e) {
    failures.push(`route src does not compile: ${r.src}`);
    return { ...r, re: /(?!)/ };
  }
});

function resolve(p) {
  for (const r of compiled) {
    const m = p.match(r.re);
    if (m) {
      if (r.status !== undefined) return r.status;
      let dest = r.dest;
      for (let i = 1; i < m.length; i++) dest = dest.split(`$${i}`).join(m[i] || '');
      return dest;
    }
  }
  return null;
}

const cases = [
  ['/api/create-order', '/api/_gateway.js?__cc_dispatch=create-order'],
  ['/site/s_abc12345', '/api/site.js?id=s_abc12345'],
  ['/api/_gateway', 404],
  ['/api/_gateway.js', 404],
  ['/api/_lib', 404],
  ['/api/does-not-exist', 404],
  ['/api/constructor', 404],
  ['/assets/a11y.css', '/assets/a11y.css'],
  ['/', '/index.html'],
  ['/customize', '/customize.html'],
  ['/checkout', '/checkout.html'],
  ['/generator', '/generator.html'],
  ['/admin', '/admin.html'],
  ['/templates/t1-luxury-birthday.html', '/templates/t1-luxury-birthday.html'],
];
for (const [p, want] of cases) {
  ok(resolve(p) === want, `route ${p} -> ${resolve(p)} (want ${want})`);
}

// Every public handler must reach its exact function or static gateway mapping.
const apiFiles = fs.readdirSync(path.join(ROOT, 'api')).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
const dedicated = new Set(['photo', 'razorpay-webhook', 'site']);
const batch = new Set([...gatewayFile.matchAll(/'([a-z-]+)': require\('\.\/([a-z-]+)\.js'\)/g)].map(match => {
  ok(match[1] === match[2], 'mismatched gateway handler ' + match[1]);
  return match[1];
}));
for (const f of apiFiles) {
  const name = f.replace(/\.js$/, '');
  const expected = dedicated.has(name) ? `/api/${f}` : `/api/_gateway.js?__cc_dispatch=${name}`;
  ok(resolve(`/api/${name}`) === expected && resolve(`/api/${f}`) === expected, `api/${name} unreachable`);
  ok(dedicated.has(name) === functions.includes(`api/${f}`), `api/${name} incorrectly bundled`);
  ok(dedicated.has(name) !== batch.has(name), `api/${name} dedicated/gateway mapping mismatch`);
}
ok(functions.includes('api/_gateway.js') && batch.size + dedicated.size === apiFiles.length, 'gateway allowlist incomplete');
ok(functions.includes('api/razorpay-webhook.js') && !batch.has('razorpay-webhook'), 'webhook must retain independent raw-body entry');

if (failures.length > 0) {
  console.error('route check FAILED:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log(`route check clean (${cases.length} paths, ${apiFiles.length} public endpoints, ${functions.length} deployed functions)`);
