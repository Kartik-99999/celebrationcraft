// assets/template-engine.js — CelebrationCraft shared template engine (schema v2).
// Single source of truth for placeholder rendering. Used by:
//   - generator.html  (final paid-site generation)
//   - customize.html  (live real-template preview)
//   - tests/templates.test.js (node render tests for all 28 templates)
// Browser: window.CCEngine. Node: module.exports. Zero dependencies.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CCEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCHEMA_VERSION = 2;

  // ── Context-aware escaping ──────────────────────────────────────────
  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeColor(c, fallback) {
    var fb = fallback || '#3B82F6';
    return /^#[0-9a-fA-F]{6}$/.test(c || '') ? c : fb;
  }

  // Only same-origin relative, https, or image data URLs. Rejects anything
  // containing quote/bracket/whitespace so the value is safe inside both
  // double-quoted HTML attributes and single-quoted JS strings.
  function sanitizeUrl(u, opts) {
    if (typeof u !== 'string' || u.length === 0 || u.length > 800000) return '';
    if (/["'<>\s]/.test(u)) return '';
    var allowBlob = !!(opts && opts.allowBlob);
    var ok = /^(https:\/\/|data:image\/[a-zA-Z0-9.+\-]+;base64,|\/)/.test(u) ||
      (allowBlob && u.indexOf('blob:') === 0);
    // Also allow site-relative paths without leading slash (e.g. images/1.png
    // in legacy fallback markup) as long as they carry no scheme.
    if (!ok && /^[A-Za-z0-9._\-/]+$/.test(u) && u.indexOf(':') === -1) ok = true;
    return ok ? u : '';
  }

  function sanitizePhotos(list, opts) {
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = 0; i < list.length && out.length < 30; i++) {
      var u = sanitizeUrl(list[i], opts);
      if (u) out.push(u);
    }
    return out;
  }

  function ordinal(n) {
    n = parseInt(n, 10);
    if (!isFinite(n)) return '';
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  function gridMinFor(count) {
    count = parseInt(count, 10) || 9;
    if (count <= 4) return 220;
    if (count <= 9) return 185;
    if (count <= 16) return 155;
    return 130;
  }

  function todayIN(now) {
    try {
      return (now || new Date()).toLocaleDateString('en-IN', {
        day: 'numeric', month: 'long', year: 'numeric'
      });
    } catch (e) { return ''; }
  }

  // ── Server-rendered photo grid (Gen-C {{PHOTO_GRID}}) ────────────────
  // Emits .ph-item markup matching t1-luxury-birthday / t2-tokyo-neon CSS.
  function buildPhotoGrid(urls, count) {
    var list = Array.isArray(urls) ? urls : [];
    var n = Math.max(parseInt(count, 10) || list.length || 0, list.length);
    var parts = [];
    for (var i = 0; i < n; i++) {
      var num = String(i + 1).padStart(2, '0');
      if (list[i]) {
        parts.push('<div class="ph-item"><img src="' + list[i] +
          '" alt="Memory ' + (i + 1) + '" loading="lazy"/>' +
          '<span class="ph-num">' + num + '</span></div>');
      } else {
        parts.push('<div class="ph-item ph-empty"><span class="ph-num">' + num +
          '</span><span class="ph-empty-icon">📷</span></div>');
      }
    }
    return parts.join('');
  }

  // ── Canonical variable map (schema v2) ──────────────────────────────
  // Every {{TOKEN}} used by any of the 28 templates must have a key here.
  function buildVars(order, opts) {
    var d = order || {};
    var E = escapeHtml;
    var date = typeof d.date === 'string' && d.date ? E(d.date) : E(todayIN());
    var name = E(d.name || 'Your Loved One');
    var rawFirst = String(d.name || '').trim().split(/\s+/)[0] || 'Friend';
    var photos = sanitizePhotos(d.photoUrls || d.photos, opts);
    var count = parseInt(d.photoCount, 10) || photos.length || 9;
    var color = escapeColor(d.color || d.accent);
    var year = String(d.year || new Date().getFullYear());
    var ageNum = parseInt(d.age, 10) || 21;
    return {
      '{{NAME}}': name,
      '{{FIRST_NAME}}': E(rawFirst),
      '{{PARTNER1}}': name,
      '{{PARTNER2}}': E(d.partner2 || d.name || 'Partner'),
      '{{PARENT1}}': name,
      '{{PARENT2}}': E(d.partner2 || 'Partner'),
      '{{AGE}}': E(d.age || '21'),
      '{{AGE_ORDINAL}}': E(ordinal(ageNum)),
      '{{TAGLINE}}': E(d.tagline || 'Wishing you a wonderful day!'),
      '{{MESSAGE}}': E(d.message || 'May this day bring you all the joy in the world.'),
      '{{FROM}}': E(d.from || 'With love'),
      '{{OCCASION}}': E(d.occasion || 'Birthday'),
      '{{ORDER_ID}}': E(d.id || d.draft_id || 'preview'),
      '{{DATE}}': date,
      '{{YEAR}}': E(year),
      '{{PHOTO_COUNT}}': String(count),
      '{{PHOTOS_JSON}}': JSON.stringify(photos),
      '{{PHOTO_URLS}}': photos.join(','),
      '{{PHOTO_GRID}}': buildPhotoGrid(photos, count),
      '{{GRID_MIN_WIDTH}}': String(gridMinFor(count)),
      '{{ACCENT}}': color,
      '{{YEARS}}': E(d.years || '1'),
      '{{DEGREE}}': E(d.degree || 'Bachelor of Technology'),
      '{{INSTITUTION}}': E(d.institution || 'Your University'),
      '{{DESTINATION}}': E(d.destination || 'A New Adventure'),
      '{{BOSS_NAME}}': E(d.bossName || 'Final Exam'),
      '{{ACHIEVEMENT}}': E(d.achievement || 'Legend Status'),
      '{{BABY_NAME}}': E(d.babyName || 'Little One'),
      '{{DUE_DATE}}': E(d.dueDate || date)
    };
  }

  // With no animation CDN, apply end states and still run interaction callbacks.
  // This intentionally implements only the small set used by our templates.
  function staticAnimations(win) {
    if (win.gsap && win.ScrollTrigger) return;
    var doc = win.document;
    function targets(value) {
      if (typeof value === 'string') return Array.from(doc.querySelectorAll(value));
      if (value && !value.nodeType && typeof value.length === 'number') return Array.from(value);
      return value ? [value] : [];
    }
    function apply(target, props) {
      targets(target).forEach(function (el) {
        if (el.style) {
          ['opacity', 'filter', 'width', 'height', 'color', 'backgroundColor', 'visibility'].forEach(function (key) {
            if (props[key] != null) el.style[key] = props[key];
          });
          if (props.autoAlpha != null) {
            el.style.opacity = props.autoAlpha;
            el.style.visibility = props.autoAlpha ? 'visible' : 'hidden';
          }
        } else {
          Object.keys(props).forEach(function (key) {
            if (Object.hasOwn(el, key) && typeof props[key] === 'number') el[key] = props[key];
          });
        }
      });
      var scope = {targets: function () { return targets(target); }};
      if (typeof props.onUpdate === 'function') props.onUpdate.call(scope);
      if (typeof props.onComplete === 'function') win.queueMicrotask(function () { props.onComplete.call(scope); });
    }
    var api = {
      registerPlugin: function () {},
      killTweensOf: function () {},
      utils: {toArray: targets},
      getProperty: function (value, key) {
        var el = targets(value)[0];
        return el && el.style ? (parseFloat(win.getComputedStyle(el)[key]) || 0) : 0;
      },
      to: function (target, props) { apply(target, props); return api; },
      from: function () { return api; },
      fromTo: function (target, initial, final) { apply(target, final); return api; },
      timeline: function () { return api; }
    };
    win.gsap = api;
    win.ScrollTrigger = {create:function (options) {
      if (typeof options.onEnter === 'function') win.queueMicrotask(function () { options.onEnter({progress:1}); });
      return {kill:function () {}};
    }};
  }

  function prepareStandalone(html) {
    var rendered = String(html).replace(/<script\b[^>]*\bsrc=["']https:\/\/vercel\.live\/_next-live\/feedback\/feedback\.js["'][^>]*>\s*<\/script>/gi, '');
    if (!rendered.includes('gsap.registerPlugin') || rendered.includes('data-cc-offline-animations')) return rendered;
    var boot = '<script data-cc-offline-animations>(' + staticAnimations.toString() + ')(window);</' + 'script>';
    return rendered.replace(/<\/head>/i, function (tag) { return boot + tag; });
  }

  // ── Render + placeholder detection ──────────────────────────────────
  function render(html, vars) {
    var out = String(html);
    var keys = Object.keys(vars || {});
    for (var i = 0; i < keys.length; i++) {
      out = out.split(keys[i]).join(vars[keys[i]]);
    }
    return prepareStandalone(out);
  }

  var PLACEHOLDER_RE = /\{\{[A-Z0-9_]+\}\}/g;

  function detectPlaceholders(html) {
    var found = String(html).match(PLACEHOLDER_RE) || [];
    var seen = {};
    var out = [];
    for (var i = 0; i < found.length; i++) {
      if (!seen[found[i]]) { seen[found[i]] = true; out.push(found[i]); }
    }
    return out;
  }

  function isAllowedTemplateFile(f) {
    return typeof f === 'string' && /^[\w\-]+\.html$/.test(f);
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    escapeHtml: escapeHtml,
    escapeColor: escapeColor,
    sanitizeUrl: sanitizeUrl,
    sanitizePhotos: sanitizePhotos,
    ordinal: ordinal,
    gridMinFor: gridMinFor,
    buildPhotoGrid: buildPhotoGrid,
    buildVars: buildVars,
    render: render,
    prepareStandalone: prepareStandalone,
    detectPlaceholders: detectPlaceholders,
    isAllowedTemplateFile: isAllowedTemplateFile
  };
});
