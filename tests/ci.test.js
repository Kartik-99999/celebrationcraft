// tests/ci.test.js — secret-scanner regression tests (node --test, zero deps).
// Proves scripts/secret-scan.sh detects key-shaped secrets, honours only the
// documented allowlist, and passes on the current tree.
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCAN = path.join(ROOT, 'scripts', 'secret-scan.sh');

function runScan(args, cwd = ROOT) {
  try {
    const out = execFileSync('bash', [SCAN, ...args], { cwd, stdio: 'pipe' });
    return { code: 0, output: String(out) };
  } catch (err) {
    return { code: err.status, output: String((err.stdout || '') + (err.stderr || '')) };
  }
}

describe('(C1) secret scanner', () => {
  it('script + documented allowlist exist', () => {
    assert.ok(fs.existsSync(SCAN), 'scanner missing');
    assert.ok(fs.statSync(SCAN).mode & 0o111, 'scanner not executable');
    const allow = fs.readFileSync(path.join(ROOT, 'scripts', 'secret-scan.allowlist'), 'utf8');
    assert.ok(allow.includes('tests/payments.test.js'), 'fixture allowlist missing');
    assert.ok(allow.includes('Synthetic env fixture'), 'allowlist reason missing');
  });

  it('flags planted key-shaped secrets (synthetic shapes, never real keys)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-scan-'));
    const bad = path.join(dir, 'plant.js');
    // Shapes are built at runtime so this file itself stays scanner-clean.
    fs.writeFileSync(bad, 'const k = "' + 'rzp_test_' + 'QWERTYUIOP12";\n');
    assert.equal(runScan([bad]).code, 1, 'planted Razorpay-shaped key not detected');
    fs.writeFileSync(bad, 'token = "' + 'AKIA' + 'IOSFODNN7EXAMPLE";\n');
    assert.equal(runScan([bad]).code, 1, 'planted AWS-shaped key not detected');
    fs.writeFileSync(bad, 'nothing sensitive here\n');
    assert.equal(runScan([bad]).code, 0, 'clean file flagged');
  });

  it('current tracked tree passes the scanner', () => {
    const r = runScan([]);
    assert.equal(r.code, 0, `tree has unsuppressed findings:\n${r.output}`);
  });

  it('no literal historical credentials survive anywhere tracked', () => {
    const out = execFileSync('git', ['ls-files'], { cwd: ROOT }).toString().split('\n').filter(Boolean);
    for (const f of out) {
      if (f === 'package-lock.json') continue;
      if (f.startsWith('scripts/') || f.startsWith('.github/')) continue; // the scanners themselves
      const p = path.join(ROOT, f);
      if (!fs.statSync(p).isFile()) continue;
      const c = fs.readFileSync(p, 'utf8');
      assert.ok(!c.includes('celebrate@' + '123'), `${f} leaks password`);
      // Historical test key must appear nowhere, not even in canary assertions
      // (pattern built at runtime so this check cannot match itself).
      const historical = new RegExp('rzp_test_' + 'SoPmr');
      assert.ok(!historical.test(c), `${f} references historical key`);
    }
  });
});
