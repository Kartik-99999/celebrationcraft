// api/publish-site.js
// Turns a paid order into a REAL public website URL.
// Server renders the order's template with the shared engine, uploads the
// finished HTML to Supabase Storage (separate origin => content isolation),
// and records the site row. Success is returned ONLY after the upload and
// the DB row both exist — never a fake URL.
//
// Auth: paid entitlement (token + store agree). Template comes from the
// SERVER order record, never from the client. Pass site_id to regenerate /
// edit your own site. Custom-design orders are fulfilled by the team.
'use strict';

const lib = require('./_lib');
const db = require('./_db');
const sites = require('./_sites');
const engine = require('../assets/template-engine');

const DATA_KEYS = new Set([
  'name', 'tagline', 'message', 'from', 'occasion', 'color', 'accent',
  'age', 'years', 'partner2', 'date', 'degree', 'institution', 'destination',
  'bossName', 'achievement', 'babyName', 'dueDate', 'photoCount', 'year', 'title',
]);
const DEFAULT_TTL_DAYS = 365;

function cleanData(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const k of Object.keys(raw).slice(0, 40)) {
    if (!DATA_KEYS.has(k)) continue;
    const v = raw[k];
    if (typeof v === 'string' && v.length <= 2000) out[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = String(v).slice(0, 32);
  }
  return out;
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'publish-site', 10, 60 * 1000)) return;
  if (!db.dbEnabled()) {
    return lib.fail(res, 501, 'Website publishing is not configured yet. You can still download your site as HTML.');
  }

  try {
    const body = req.body || {};
    const { entitlement, data, photo_ids, expires_in_days, site_id } = body;

    const order = await sites.paidOrderFor(entitlement);
    if (!order) return lib.fail(res, 403, 'Publishing requires a paid order.');
    if (!order.template || order.template === 'custom') {
      return lib.fail(res, 400, 'Custom designs are hand-built and delivered by our team within 48 hours.');
    }

    const orderData = cleanData(data);
    // Update path: regenerate your own site (edit flow).
    let siteId = null;
    let existing = null;
    if (typeof site_id === 'string' && site_id) {
      if (!/^s_[A-Za-z0-9_-]{8,64}$/.test(site_id)) return lib.fail(res, 400, 'Invalid site id.');
      const { rows } = await db.select('sites', {
        filters: [`id=eq.${encodeURIComponent(site_id)}`, `order_id=eq.${encodeURIComponent(order.id)}`],
        selectCols: 'id,status,expires_at', limit: 1,
      });
      if (rows.length === 0 || rows[0].status === 'deleted') {
        return lib.fail(res, 404, 'Site not found for this order.');
      }
      siteId = site_id;
      existing = rows[0];
    } else {
      siteId = sites.newSiteId();
    }

    if (photo_ids !== undefined && !sites.validPhotoIds(photo_ids)) {
      return lib.fail(res, 400, 'Use up to 21 unique photo references.');
    }
    const photoIds = photo_ids !== undefined ? photo_ids : existing ? await sites.previousPhotoIds(db, siteId) : [];
    if (!sites.validPhotoIds(photoIds)) return lib.fail(res, 409, 'The previous photos could not be recovered; the existing site was not replaced.');
    if (existing && expires_in_days === undefined && !(Date.parse(existing.expires_at) > Date.now())) {
      return lib.fail(res, 409, 'The share link has expired; request a new expiry before republishing.');
    }
    const base = sites.publicBaseUrl(req);
    const photoUrls = [];
    for (const pid of photoIds) {
      if (typeof pid !== 'string' || pid.length > 128) {
        return lib.fail(res, 400, 'Invalid photo reference.');
      }
      const { rows } = await db.select('photos', {
        filters: [`id=eq.${encodeURIComponent(pid)}`, `order_id=eq.${encodeURIComponent(order.id)}`],
        selectCols: 'id', limit: 1,
      });
      if (rows.length === 0) return lib.fail(res, 400, 'One of the photos does not belong to this order.');
      photoUrls.push(`${base}/api/photo?id=${encodeURIComponent(pid)}`);
    }

    const rendered = sites.renderSite(order.template, orderData, photoUrls);
    if (!rendered.ok) return lib.fail(res, 422, rendered.error);

    let ttlDays = DEFAULT_TTL_DAYS;
    if (expires_in_days !== undefined) {
      const n = Number(expires_in_days);
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        return lib.fail(res, 400, 'Expiry must be between 1 and 3650 days.');
      }
      ttlDays = n;
    }
    const expiresAt = existing && expires_in_days === undefined ? existing.expires_at : new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
    const siteUrl = `${base}/site/${siteId}`;
    const title = `${orderData.name || 'Celebration'} — ${orderData.occasion || order.occasion || 'Celebration'}`;
    const html = sites.injectOgTags(rendered.html, {
      title, description: orderData.tagline || orderData.message || '',
      imageUrl: photoUrls[0] || '', siteUrl,
    }) + `\n<!--CC_PHOTO_IDS:${JSON.stringify(photoIds)}-->\n`;

    await db.storageUpload('photos', sites.photoManifestPath(siteId), Buffer.from(JSON.stringify(photoIds)), 'application/json');

    // Upload FIRST, then record. Only both-together counts as published.
    await db.storageUpload('sites', `${siteId}/index.html`, Buffer.from(html, 'utf8'), 'text/html; charset=utf-8');
    const row = await db.upsert('sites', {
      id: siteId,
      order_id: order.id,
      template_file: order.template,
      title: title.slice(0, 200),
      status: 'published',
      expires_at: expiresAt,
    }, 'id');
    await db.audit('customer', site_id ? 'site.regenerate' : 'site.publish', 'sites', siteId,
      { order_id: order.id, bytes: html.length }, lib.clientIp(req));

    return res.status(200).json({
      ok: true, site_id: siteId, url: siteUrl, expires_at: row.expires_at || expiresAt,
      qr_data: siteUrl,
    });
  } catch (err) {
    return lib.serverError(res, err, 'Publishing failed. Please try again.');
  }
};
