// tests/templates.test.js — P1 template-pipeline render tests (node --test, zero deps).
// Renders ALL 28 templates through the shared engine and proves: zero
// leftover placeholders, intact photo URLs (comma-safe JSON), inert XSS,
// fail-closed URL/color handling, and registry↔server price parity.
// Run: npm test
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const engine = require('../assets/template-engine');
const registry = JSON.parse(read('templates/registry.json'));

// Realistic fixture: data-URL photos (note the prefix comma that broke the
// old comma-join pipeline), XSS payloads in every text field, hostile color.
const PHOTO_A = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAAAAAAFFDhv7+/v76oP3//vz9+g==';
const PHOTO_B = 'https://cdn.example.com/pic-2.jpg?x=1&y=2';
const XSS = '<img src=x onerror=alert(1)>';
const EVIL_COLOR = 'red;}</style><script>alert(1)</script>';

function fixture(photoUrls) {
  return {
    id: 'order_test123', templateFile: 't-aurora-birthday.html',
    name: XSS, tagline: XSS, message: XSS, from: XSS,
    occasion: 'birthday', color: EVIL_COLOR,
    photoCount: 9, photoUrls: photoUrls || [PHOTO_A, PHOTO_B],
    age: '21', years: '5', partner2: XSS,
  };
}

function renderFile(file, order) {
  const raw = read('templates/' + file);
  return engine.render(raw, engine.buildVars(order || fixture()));
}

// ── (1) central registry ─────────────────────────────────────────────
describe('(T1) central versioned registry', () => {
  it('registry declares schema v2 matching the engine', () => {
    assert.equal(registry.schemaVersion, 2);
    assert.equal(engine.SCHEMA_VERSION, 2);
    assert.equal(registry.engine, 'assets/template-engine.js');
  });

  it('registry lists exactly the 28 shipped templates, all on disk', () => {
    assert.equal(registry.count, 28);
    assert.equal(registry.templates.length, 28);
    const ids = new Set(), files = new Set();
    for (const t of registry.templates) {
      assert.ok(t.id && t.file && t.name && t.category, JSON.stringify(t));
      assert.equal(t.price, 100);
      assert.equal(t.schema, 2);
      assert.ok(!ids.has(t.id), 'dup id ' + t.id);
      assert.ok(!files.has(t.file), 'dup file ' + t.file);
      ids.add(t.id); files.add(t.file);
      assert.equal(t.id + '.html', t.file, 'id/file drift ' + t.id);
      assert.ok(fs.existsSync(path.join(ROOT, 'templates', t.file)), 'missing ' + t.file);
    }
    // No orphan template files outside the registry.
    const onDisk = fs.readdirSync(path.join(ROOT, 'templates'))
      .filter((f) => f.endsWith('.html')).sort();
    assert.deepEqual(onDisk, [...files].sort());
  });

  it('registry matches the server price authority (api/_lib.js)', () => {
    const lib = require('../api/_lib');
    assert.equal(lib.TEMPLATE_FILES.size, 28);
    for (const t of registry.templates) {
      assert.ok(lib.TEMPLATE_FILES.has(t.file), 'server missing ' + t.file);
      assert.equal(lib.basePriceFor(t.file), 100);
    }
    assert.equal(lib.basePriceFor('custom'), 500);
  });
});

// ── (2) engine unit behaviour ────────────────────────────────────────
describe('(T2) engine escaping + validation', () => {
  it('escapeHtml neutralizes tags and quotes', () => {
    assert.equal(engine.escapeHtml(XSS), '&lt;img src=x onerror=alert(1)&gt;');
    assert.equal(engine.escapeHtml('"q\'&<>'), '&quot;q&#39;&amp;&lt;&gt;');
  });

  it('escapeColor allowlists #rrggbb only', () => {
    assert.equal(engine.escapeColor('#8B5CF6'), '#8B5CF6');
    assert.equal(engine.escapeColor(EVIL_COLOR), '#3B82F6');
    assert.equal(engine.escapeColor('red'), '#3B82F6');
    assert.equal(engine.escapeColor('#fff'), '#3B82F6');
  });

  it('sanitizeUrl admits https/data/relative, rejects hostile schemes', () => {
    assert.equal(engine.sanitizeUrl(PHOTO_A), PHOTO_A);
    assert.equal(engine.sanitizeUrl(PHOTO_B), PHOTO_B);
    assert.equal(engine.sanitizeUrl('javascript:alert(1)'), '');
    assert.equal(engine.sanitizeUrl('data:text/html,<script>'), '');
    assert.equal(engine.sanitizeUrl('https://x.com/a"b'), '');
    assert.equal(engine.sanitizeUrl('<img src=x>'), '');
    assert.equal(engine.sanitizeUrl('blob:abc-123'), '');
    assert.equal(engine.sanitizeUrl('blob:abc-123', { allowBlob: true }), 'blob:abc-123');
  });

  it('buildPhotoGrid emits escaped .ph-item markup for Gen-C', () => {
    const grid = engine.buildPhotoGrid([PHOTO_A], 3);
    assert.ok(grid.includes('src="' + PHOTO_A + '"'));
    assert.ok(grid.includes('ph-empty'), 'missing filler tiles');
    assert.equal((grid.match(/<div class="ph-item/g) || []).length, 3);
  });

  it('detectPlaceholders finds leftovers; isAllowedTemplateFile blocks traversal', () => {
    assert.deepEqual(engine.detectPlaceholders('a {{NAME}} b {{NAME}} c'), ['{{NAME}}']);
    assert.deepEqual(engine.detectPlaceholders('clean'), []);
    assert.ok(engine.isAllowedTemplateFile('t1-luxury-birthday.html'));
    assert.ok(!engine.isAllowedTemplateFile('../api/_lib.js'));
    assert.ok(!engine.isAllowedTemplateFile('x.html;rm'));
  });

  it('every placeholder used by any template exists in the engine map', () => {
    const keys = new Set(Object.keys(engine.buildVars(fixture())));
    const re = /\{\{[A-Z0-9_]+\}\}/g;
    for (const t of registry.templates) {
      const raw = read('templates/' + t.file);
      for (const tok of raw.match(re) || []) {
        assert.ok(keys.has(tok), `${t.file}: engine lacks ${tok}`);
      }
    }
  });
});

// ── (3) per-template render: ALL 28 ──────────────────────────────────
describe('(T3) all 28 templates render cleanly', () => {
  for (const t of registry.templates) {
    it(`${t.file}: zero leftover placeholders`, () => {
      const out = renderFile(t.file);
      assert.deepEqual(engine.detectPlaceholders(out), [],
        `${t.file} leftovers: ${engine.detectPlaceholders(out).join(',')}`);
      assert.ok(out.length > 1000, t.file + ' suspiciously short');
    });

    it(`${t.file}: photo data URL survives intact (comma-safe)`, () => {
      const out = renderFile(t.file);
      assert.ok(out.includes(PHOTO_A), t.file + ': data-URL photo missing/broken');
      assert.ok(out.includes(PHOTO_B), t.file + ': https photo missing');
    });

    it(`${t.file}: XSS payload renders inert`, () => {
      const out = renderFile(t.file);
      assert.ok(!out.includes(XSS), t.file + ': raw XSS payload in output');
      assert.ok(!out.includes('<script>alert(1)</script>'), t.file + ': evil color broke out');
      // Every template consumes at least one text token, so the escaped
      // payload must be observable somewhere in the output.
      assert.ok(out.includes('&lt;img'), t.file + ': expected escaped text nowhere found');
    });
  }

  it('hostile photo URLs never reach output (all 28)', () => {
    const evil = fixture(['javascript:alert(1)', 'data:text/html;base64,PGltZz4=']);
    for (const t of registry.templates) {
      const out = renderFile(t.file, evil);
      assert.ok(!out.includes('javascript:'), t.file + ': javascript: URL leaked');
      assert.ok(!out.includes('data:text/html'), t.file + ': html data URL leaked');
      assert.deepEqual(engine.detectPlaceholders(out), [], t.file + ' leftovers');
    }
  });

  it('no template uses the legacy comma-split photo loader', () => {
    for (const t of registry.templates) {
      const raw = read('templates/' + t.file);
      assert.ok(!raw.includes('"{{PHOTO_URLS}}".split'),
        t.file + ': legacy comma-split loader still present');
      assert.ok(raw.includes('PHOTOS_JSON') || raw.includes('PHOTO_GRID'),
        t.file + ': no JSON/grid photo path');
    }
  });
});

// ── (4) page wiring ──────────────────────────────────────────────────
describe('(T4) pages use the shared engine + honest copy', () => {
  it('generator renders via CCEngine and fails closed', () => {
    const html = read('generator.html');
    for (const tok of ['assets/template-engine.js', 'CCEngine.buildVars',
      'CCEngine.render', 'CCEngine.detectPlaceholders', 'escHtmlGen',
      'genFailed', 'renderGenError', 'await generateSiteHTML(); showSuccess()',
      "setAttribute('sandbox','allow-scripts')"]) {
      assert.ok(html.includes(tok), 'generator.html missing ' + tok);
    }
    assert.ok(!html.includes('celebrationcraft.in/site/'), 'fake public link remains');
    assert.ok(!html.includes('photoUrlsStr'), 'comma pipeline remains');
  });

  it('customize previews the real template with race guard + quota-safe save', () => {
    const html = read('customize.html');
    for (const tok of ['assets/template-engine.js', 'renderRealPreview',
      'renderMockPreview', 'previewReq', 'templateCache',
      'cc_photos_degraded', 'window.confirm', 'renderPreviewFrame']) {
      assert.ok(html.includes(tok), 'customize.html missing ' + tok);
    }
    assert.ok(html.includes('t2-tokyo-neon.html'), 'tokyo-neon not cataloged');
  });

  it('index/app catalogs carry all 28 files with honest pricing', () => {
    for (const f of ['index.html', 'app.html', 'customize.html']) {
      const html = read(f);
      for (const t of registry.templates) {
        assert.ok(html.includes(t.file), `${f} missing ${t.file}`);
      }
    }
    for (const f of ['index.html', 'app.html']) {
      const html = read(f);
      assert.ok(!html.includes('₹</sup>199') && !html.includes('>199<'),
        f + ': unimplemented Rs199 tier still advertised');
      assert.ok(!html.includes('Choose Premium'), f + ': premium CTA remains');
      assert.ok(!html.includes('Shareable Link'), f + ': share-link claim remains');
    }
    assert.ok(read('index.html').includes('28 Premium Templates'));
    assert.ok(read('app.html').includes('28 Premium Templates'));
  });

  it('no hardcoded demo identity survives in any template', () => {
    for (const t of registry.templates) {
      const raw = read('templates/' + t.file);
      assert.ok(!raw.includes('Harshita'), t.file + ': hardcoded demo name');
      assert.ok(!raw.includes('images/${i}.png'), t.file + ': broken local image refs');
    }
  });
});
