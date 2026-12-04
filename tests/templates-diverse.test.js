// tests/templates-diverse.test.js — P5 realistic-persona render sweep.
// Every template × diverse personas: zero leftovers, escaped output, sane photos.
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const engine = require('../assets/template-engine');
const registry = require('../templates/registry.json');

const PHOTO = 'https://example.test/p1.jpg?q=a,b&x=1';
const PERSONAS = [
  { name: 'Aarav Sharma', tagline: 'Happy Birthday!', message: 'Have a great day', from: 'Mom & Dad', occasion: 'Birthday', age: '7', photoUrls: [PHOTO] },
  { name: 'Ananya Iyer', tagline: 'शुभ जन्मदिन 🎉', message: 'ढेर सारी शुभकामनाएँ!', from: 'पापा', occasion: 'Birthday', age: '21', photoUrls: [PHOTO, PHOTO, PHOTO], color: '#8B5CF6' },
  { name: 'Mohammed Rizwan Khan Abdullah Siddiqui', tagline: 'x'.repeat(200), message: 'y'.repeat(500), from: 'z'.repeat(120), occasion: 'Anniversary', years: '25', partner2: 'Fatima', photoUrls: [] },
  { name: '<img src=x onerror=alert(1)>', tagline: '"><svg onload=alert(2)>', message: '{{NAME}} {{PHOTOS_JSON}}', from: 'javascript:alert(3)', occasion: 'Birthday', age: '30', photoUrls: ['javascript:alert(4)', 'data:text/html,<h1>x</h1>', PHOTO] },
  { name: 'Meera & "Arjun"', tagline: "It's a \"celebration\" <3", message: 'A & B > C', from: 'O’Brien', occasion: 'Baby Shower', babyName: 'Aadhya', photoUrls: Array.from({ length: 12 }, (_, i) => `https://example.test/${i}.jpg`) },
  { name: 'K', tagline: '', message: '', from: '', occasion: 'Graduation', degree: 'Ph.D. Astrophysics', institution: 'IIT Bombay', photoUrls: [PHOTO], color: 'not-a-color' },
];

describe('(TD) all templates × realistic personas', () => {
  it('registry lists exactly the 28 shipped files', () => {
    const files = fs.readdirSync(path.join(ROOT, 'templates')).filter((f) => f.endsWith('.html'));
    assert.equal(registry.templates.length, 28);
    assert.deepEqual(new Set(registry.templates.map((t) => t.file)), new Set(files));
  });

  for (const t of registry.templates) {
    it(`${t.file}: renders cleanly for all personas`, () => {
      const src = fs.readFileSync(path.join(ROOT, 'templates', t.file), 'utf8');
      for (const [pi, p] of PERSONAS.entries()) {
        const vars = engine.buildVars({ ...p, id: `TEST-${pi}` }, {});
        const out = engine.render(src, vars);
        // Escaped user input may echo placeholder-looking text (safe content,
        // not an unrendered directive): only flag leftovers the persona did
        // not itself supply.
        const supplied = new Set(engine.detectPlaceholders(JSON.stringify(p)));
        const real = engine.detectPlaceholders(out).filter((ph) => !supplied.has(ph));
        assert.deepEqual(real, [], `${t.file} persona ${pi}: leftover placeholders`);
        assert.ok(!out.includes('<img src=x onerror'), `${t.file} persona ${pi}: XSS survived`);
        // Hostile schemes must never reach an active URL context (escaped
        // text echoes elsewhere are inert content, not injections).
        assert.ok(!/(src|href)\s*=\s*["']?\s*javascript:/i.test(out), `${t.file} persona ${pi}: hostile URL in active context`);
        assert.ok(!/url\(\s*["']?\s*javascript:/i.test(out), `${t.file} persona ${pi}: hostile CSS url`);
        assert.ok(!out.includes('{{NAME}}') || p.message.includes('{{'), `${t.file} persona ${pi}: injection echoed raw`);
        assert.ok(out.length > 1000, `${t.file} persona ${pi}: suspiciously small output`);
      }
    });
  }

  it('photo counts respected: 0 photos never emit broken img tags', () => {
    for (const t of registry.templates) {
      const src = fs.readFileSync(path.join(ROOT, 'templates', t.file), 'utf8');
      const out = engine.render(src, engine.buildVars({ name: 'No Photos', photoUrls: [] }, {}));
      assert.ok(!/src=""|src="undefined"|src="{{/.test(out), `${t.file}: broken img src`);
    }
  });
});
