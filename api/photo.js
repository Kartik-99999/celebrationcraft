// api/photo.js — access-controlled photo serving: GET /api/photo?id=<uuid>.
// Photos live in a PRIVATE bucket. A photo is viewable only when its order
// has at least one published, non-expired, non-deleted site — i.e. exactly
// the photos embedded in live celebration pages. Serves a short-lived (1h)
// signed redirect; the bytes never pass through this function.
'use strict';

const lib = require('./_lib');
const db = require('./_db');

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'photo-view', 300, 60 * 1000)) return;

  try {
    const q = req.query || {};
    const id = q.id;
    if (typeof id !== 'string' || id.length < 8 || id.length > 128) {
      return lib.fail(res, 400, 'Invalid photo reference.');
    }
    if (!db.dbEnabled()) return lib.fail(res, 503, 'Photo storage is not configured.');

    const { rows } = await db.select('photos', {
      filters: [`id=eq.${encodeURIComponent(id)}`],
      selectCols: 'id,order_id,storage_path', limit: 1,
    });
    const photo = rows[0];
    if (!photo) return lib.fail(res, 404, 'Photo not found.');

    const { rows: live } = await db.select('sites', {
      filters: [
        `order_id=eq.${encodeURIComponent(photo.order_id)}`,
        'status=eq.published',
        `expires_at=gte.${encodeURIComponent(new Date().toISOString())}`,
      ],
      selectCols: 'id', limit: 1,
    });
    if (live.length === 0) {
      return lib.fail(res, 404, 'Photo not found.');
    }
    const signed = await db.storageSign('photos', photo.storage_path, 3600);
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('Location', signed);
    return res.status(302).end();
  } catch (err) {
    return lib.serverError(res, err, 'Could not load this photo. Please try again.');
  }
};
