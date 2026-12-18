// api/upload-photo.js
// Authenticated photo upload for paid orders -> Supabase Storage (photos).
// The browser uploads AFTER payment; each photo is bound to a paid order so
// published sites can serve real <img> URLs instead of fragile base64 blobs.
//
// Auth: signed entitlement token (same gate as /api/order-status) + the
// server store must still say status === 'paid' (refunds revoke uploads).
// Validation: content-type allowlist, magic-byte sniffing, 3 MiB cap,
// per-order photo cap (12). Metadata row in photos table.
// Honest 501 when Supabase Storage is not configured.
'use strict';

const crypto = require('crypto');
const lib = require('./_lib');
const store = require('./_orders');
const db = require('./_db');
const {MAX_HOSTED_PHOTOS} = require('./_sites');

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_PHOTOS_PER_ORDER = MAX_HOSTED_PHOTOS;
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp']);

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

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

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'upload-photo', 30, 60 * 1000)) return;
  if (!db.dbEnabled()) {
    return lib.fail(res, 501, 'Photo storage is not configured yet. Your photos stay in this browser for now.');
  }

  try {
    const body = req.body || {};
    const { entitlement, filename, content_type, data_base64 } = body;

    const order = await paidOrderFor(entitlement);
    if (!order) return lib.fail(res, 403, 'Upload requires a paid order.');

    if (!lib.isStr(filename, 128) || !lib.isStr(content_type, 32) || typeof data_base64 !== 'string') {
      return lib.fail(res, 400, 'Missing photo data.');
    }
    if (!ALLOWED.has(content_type)) {
      return lib.fail(res, 400, 'Only JPEG, PNG or WebP photos are accepted.');
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(data_base64) || data_base64.length > Math.ceil(MAX_BYTES * 4 / 3) + 16) {
      return lib.fail(res, 400, 'Photo is too large or not valid base64.');
    }
    let buf;
    try {
      buf = Buffer.from(data_base64, 'base64');
    } catch (_) {
      return lib.fail(res, 400, 'Photo is not valid base64.');
    }
    if (buf.length === 0 || buf.length > MAX_BYTES) {
      return lib.fail(res, 400, 'Photo must be between 1 byte and 3 MiB.');
    }
    const sniffed = sniff(buf);
    if (!sniffed) return lib.fail(res, 400, 'File is not a real image.');
    if (sniffed !== content_type) {
      return lib.fail(res, 400, 'Photo type does not match its contents.');
    }

    const { rows } = await db.select('photos', {
      filters: [`order_id=eq.${encodeURIComponent(order.id)}`],
      selectCols: 'id', limit: MAX_PHOTOS_PER_ORDER + 1,
    });
    if (rows.length >= MAX_PHOTOS_PER_ORDER) {
      return lib.fail(res, 400, `This order already has ${MAX_PHOTOS_PER_ORDER} photos.`);
    }

    const ext = sniffed === 'image/png' ? 'png' : sniffed === 'image/webp' ? 'webp' : 'jpg';
    const objectPath = `${order.id}/${crypto.randomUUID()}.${ext}`;
    await db.storageUpload('photos', objectPath, buf, sniffed);
    const row = await db.insert('photos', {
      order_id: order.id,
      storage_path: objectPath,
      content_type: sniffed,
      size_bytes: buf.length,
    });
    await db.audit('customer', 'photo.upload', 'photos', row.id, { order_id: order.id, bytes: buf.length }, lib.clientIp(req));

    return res.status(200).json({
      ok: true,
      photo_id: row.id,
      // Private bucket: sites serve via /api/photo?id= (signed check) — P3.
      // Until then the uploader keeps its local copy; nothing is lost.
      storage_path: objectPath,
      bytes: buf.length,
    });
  } catch (err) {
    return lib.serverError(res, err, 'Photo upload failed. Please try again.');
  }
};
