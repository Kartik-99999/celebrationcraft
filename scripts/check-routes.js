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
const ok = (cond, msg) => { if (!cond) failures.push(msg); };

ok(Array.isArray(v.routes) && v.routes.length > 0, 'no routes defined');
ok(Array.isArray(v.builds) && v.builds.some((b) => String(b.src).includes('api/')), 'no api build');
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
      let dest = r.dest;
      for (let i = 1; i < m.length; i++) dest = dest.split(`$${i}`).join(m[i] || '');
      return dest;
    }
  }
  return null;
}

const cases = [
  ['/api/create-order', '/api/create-order'],
  ['/site/s_abc12345', '/api/site?id=s_abc12345'],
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

// Every committed api entrypoint must be reachable through the /api/* route.
const apiFiles = fs.readdirSync(path.join(ROOT, 'api')).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
for (const f of apiFiles) {
  const name = f.replace(/\.js$/, '');
  ok(resolve(`/api/${name}`) === `/api/${name}`, `api/${name} unreachable`);
}

if (failures.length > 0) {
  console.error('route check FAILED:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log(`route check clean (${cases.length} paths, ${apiFiles.length} api entrypoints)`);
