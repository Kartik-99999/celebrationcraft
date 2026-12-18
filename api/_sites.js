// api/_sites.js — shared publishing helpers (zero deps, Node 18+).
// Server-side site rendering reuses the SAME engine as the browser
// (assets/template-engine.js) so published output matches the preview.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const lib = require('./_lib');
const store = require('./_orders');
const engine = require('../assets/template-engine');

function newSiteId() {
  return 's_' + crypto.randomBytes(12).toString('base64url');
}

// Same paid gate as upload-photo: token + store must agree on paid.
async function paidOrderFor(entitlement) {
  if (typeof entitlement !== 'string' || !entitlement) return null;
  const tok = lib.verifyToken(entitlement, 'entitlement');
  if (!tok || !tok.order_id || !tok.payment_id) return null;
  const rec = tok.local_order_id
    ? await store.findById(tok.local_order_id)
    : await store.findByRzpOrderId(tok.order_id);
  if (!rec || rec.status !== 'paid') return null;
  if (!rec.payment_id || rec.payment_id !== tok.payment_id) return null;
  return rec;
}

function readTemplateFile(templateFile) {
  if (!engine.isAllowedTemplateFile(templateFile)) return null;
  if (!lib.TEMPLATE_FILES.has(templateFile)) return null;
  const p = path.join(__dirname, '..', 'templates', templateFile);
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (_) {
    return null;
  }
}

// orderData: validated plain fields. photoUrls: absolute https URLs.
// Returns {ok:true, html} or {ok:false, error}.
function renderSite(templateFile, orderData, photoUrls) {
  const src = readTemplateFile(templateFile);
  if (!src) return { ok: false, error: 'Unknown template.' };
  const d = orderData && typeof orderData === 'object' ? orderData : {};
  const photos = engine.sanitizePhotos(photoUrls || []);
  const vars = engine.buildVars({ ...d, photoUrls: photos, photos: photos }, {});
  const html = engine.render(src, vars);
  const leftover = engine.detectPlaceholders(html);
  if (leftover.length > 0) {
    return { ok: false, error: `Template has unresolved variables: ${leftover.slice(0, 5).join(', ')}` };
  }
  if (html.length < 1000) return { ok: false, error: 'Rendered site is unexpectedly small.' };
  return { ok: true, html };
}

function injectOgTags(html, { title, description, imageUrl, siteUrl }) {
  const t = engine.escapeHtml(title || 'Celebration');
  const desc = engine.escapeHtml(description || 'A personalised celebration website made with CelebrationCraft.');
  const img = imageUrl && !/["'<>]/.test(imageUrl) ? imageUrl : '';
  const url = siteUrl && !/["'<>]/.test(siteUrl) ? siteUrl : '';
  const tags = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${t}">`,
    `<meta property="og:description" content="${desc}">`,
    img ? `<meta property="og:image" content="${img}">` : '',
    url ? `<meta property="og:url" content="${url}">` : '',
    `<meta name="twitter:card" content="summary_large_image">`,
  ].filter(Boolean).join('\n    ');
  if (html.includes('</head>')) return html.replace('</head>', `    ${tags}\n  </head>`);
  return `${tags}\n${html}`;
}

function publicBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return String(process.env.PUBLIC_BASE_URL).replace(/\/+$/, '');
  const host = req && req.headers && req.headers.host;
  const proto = (req && req.headers && req.headers['x-forwarded-proto']) || 'https';
  if (host && /^[a-zA-Z0-9.:-]+$/.test(host)) return `${proto}://${host}`;
  return 'https://celebrationcraft.in';
}

const MAX_HOSTED_PHOTOS = 21;
const photoManifestPath = id => `site-manifests/${id}.json`;
function validPhotoIds(ids) {
  return Array.isArray(ids) && ids.length <= MAX_HOSTED_PHOTOS && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id));
}
function parseManifest(raw) {
  try { const ids = JSON.parse(raw); return validPhotoIds(ids) ? ids : null; }
  catch (_) { return null; }
}
async function previousPhotoIds(db, id) {
  const html = await db.storageRead('sites', `${id}/index.html`);
  if (html !== null) {
    const marker = html.match(/<!--CC_PHOTO_IDS:(\[[^\r\n]*\])-->/);
    if (marker) return parseManifest(marker[1]);
    const embedded = [...html.matchAll(/\/api\/photo\?id=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi)].map(m => m[1]);
    return [...new Set(embedded)];
  }
  const saved = await db.storageRead('photos', photoManifestPath(id));
  return saved === null ? null : parseManifest(saved);
}

module.exports = {MAX_HOSTED_PHOTOS, photoManifestPath, validPhotoIds, previousPhotoIds,
  newSiteId, paidOrderFor, readTemplateFile, renderSite, injectOgTags, publicBaseUrl,
};
