// api/unpublish-site.js + api/delete-site.js share this owner-gated helper.
// Only the paid order that created the site may change or remove it.
'use strict';

const lib = require('./_lib');
const db = require('./_db');
const sites = require('./_sites');

async function ownerSite(order, siteId) {
  const { rows } = await db.select('sites', {
    filters: [`id=eq.${encodeURIComponent(siteId)}`, `order_id=eq.${encodeURIComponent(order.id)}`],
    selectCols: 'id,status,order_id', limit: 1,
  });
  return rows[0] || null;
}

function makeHandler(mode) {
  return async function handler(req, res) {
    lib.setCors(res, req);
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
    if (!await lib.enforceRateLimit(req, res, `site-${mode}`, 20, 60 * 1000)) return;
    if (!db.dbEnabled()) return lib.fail(res, 501, 'Publishing is not configured on this deployment.');
    try {
      const body = req.body || {};
      const { entitlement, site_id } = body;
      const order = await sites.paidOrderFor(entitlement);
      if (!order) return lib.fail(res, 403, 'This action requires the paid order.');
      if (typeof site_id !== 'string' || !/^s_[A-Za-z0-9_-]{8,64}$/.test(site_id)) {
        return lib.fail(res, 400, 'Invalid site id.');
      }
      const site = await ownerSite(order, site_id);
      if (!site || site.status === 'deleted') return lib.fail(res, 404, 'Site not found for this order.');
      // Revoke bytes FIRST: the sites bucket is public, so a DB-only status
      // flip would leave the HTML directly reachable. Removal failure aborts
      // with 502 (never report revocation we did not perform).
      try {
        if (mode === 'unpublish' && site.status === 'published') {
          const ids = await sites.previousPhotoIds(db, site_id);
          if (sites.validPhotoIds(ids)) await db.storageUpload('photos', sites.photoManifestPath(site_id), Buffer.from(JSON.stringify(ids)), 'application/json');
        }
        await db.storageRemove('sites', `${site_id}/index.html`);
      } catch (err) {
        console.error(`[site-${mode}] storage revoke failed:`, err && err.message ? err.message : err);
        return lib.fail(res, 502, 'Could not reach site storage. Please try again.');
      }
      if (mode === 'delete') {
        // Personal-data erasure: remove the order's photos (bytes + rows).
        // Financial records (orders/payments) are retained for reconciliation.
        const { rows: photos } = await db.select('photos', {
          filters: [`order_id=eq.${encodeURIComponent(order.id)}`],
          selectCols: 'id,storage_path', limit: 100,
        });
        const paths = photos.map((p) => p.storage_path).filter(Boolean);
        if (paths.length > 0) {
          try {
            await db.storageRemove('photos', paths);
          } catch (err) {
            console.error('[site-delete] photo revoke failed:', err && err.message ? err.message : err);
            return lib.fail(res, 502, 'Could not reach photo storage. Please try again.');
          }
          for (const p of photos) {
            try { await db.delEq('photos', 'id', p.id); } catch (_) { /* row already gone */ }
          }
        }
        await db.storageRemove('photos', sites.photoManifestPath(site_id));
        await db.updateEq('sites', { status: 'deleted', deleted_at: new Date().toISOString() }, 'id', site_id);
      } else {
        await db.updateEq('sites', { status: 'unpublished' }, 'id', site_id);
      }
      await db.audit('customer', `site.${mode}`, 'sites', site_id, { order_id: order.id }, lib.clientIp(req));
      return res.status(200).json({ ok: true, site_id, status: mode === 'delete' ? 'deleted' : 'unpublished' });
    } catch (err) {
      return lib.serverError(res, err, 'Action failed. Please try again.');
    }
  };
}

module.exports = { makeHandler };
