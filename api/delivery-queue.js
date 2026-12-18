// api/delivery-queue.js — enqueue a WhatsApp delivery for a paid order.
// Customer path: entitlement proves order ownership, recipient is validated,
// opt-outs are honoured, and (order, recipient, site) dedupes so retries
// never double-enqueue. Queueing is NOT delivery: status stays 'queued'
// until api/delivery-run.js gets a provider response.
'use strict';

const lib = require('./_lib');
const db = require('./_db');
const sites = require('./_sites');
const wa = require('./_wa');

async function isOptedOut(recipient) {
  try {
    const { rows } = await db.select('customers', {
      filters: [`whatsapp=eq.${encodeURIComponent(recipient)}`],
      selectCols: 'opt_out', limit: 1,
    });
    return rows.length > 0 && rows[0].opt_out === true;
  } catch (_) {
    return false;
  }
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'delivery-queue', 10, 60 * 1000)) return;
  if (!db.dbEnabled()) {
    return lib.fail(res, 501, 'Automatic delivery is not configured yet. Please use the manual WhatsApp share button.');
  }

  if (process.env.VERCEL_ENV === 'preview' && !wa.mockMode()) {
    return lib.fail(res, 501, 'Automatic delivery is disabled in Preview.');
  }
  try {
    const body = req.body || {};
    const { entitlement, recipient, site_id, consent } = body;

    const order = await sites.paidOrderFor(entitlement);
    if (!order) return lib.fail(res, 403, 'Delivery requires a paid order.');

    const to = wa.normalizeRecipient(recipient);
    if (!to) return lib.fail(res, 400, 'Enter a valid WhatsApp number (10–15 digits).');
    if (consent !== true) {
      return lib.fail(res, 400, 'Please confirm you want the link sent to this number.');
    }

    let siteId = null;
    if (site_id !== undefined && site_id !== null && site_id !== '') {
      if (typeof site_id !== 'string' || !/^s_[A-Za-z0-9_-]{8,64}$/.test(site_id)) {
        return lib.fail(res, 400, 'Invalid site reference.');
      }
      const { rows } = await db.select('sites', {
        filters: [`id=eq.${encodeURIComponent(site_id)}`, `order_id=eq.${encodeURIComponent(order.id)}`],
        selectCols: 'id,status', limit: 1,
      });
      if (rows.length === 0 || rows[0].status === 'deleted') {
        return lib.fail(res, 404, 'Site not found for this order.');
      }
      siteId = site_id;
    }

    if (await isOptedOut(to)) {
      return lib.fail(res, 409, 'This number has opted out of WhatsApp messages. Remove the opt-out first.');
    }

    const dedupeKey = `${order.id}:${to}:${siteId || 'nosite'}`;
    try {
      const row = await db.insert('deliveries', {
        order_id: order.id,
        site_id: siteId,
        recipient: to,
        provider: 'mock',
        status: 'queued',
        dedupe_key: dedupeKey,
      });
      await db.audit('customer', 'delivery.enqueue', 'deliveries', row.id,
        { order_id: order.id, recipient: to.slice(0, 6) + '****' }, lib.clientIp(req));
      return res.status(200).json({ ok: true, queued: true, delivery_id: row.id, status: 'queued' });
    } catch (err) {
      if (err && (err.status === 409 || /duplicate|unique/i.test(err.body || ''))) {
        return res.status(200).json({ ok: true, queued: true, deduplicated: true, status: 'queued' });
      }
      throw err;
    }
  } catch (err) {
    return lib.serverError(res, err, 'Could not queue delivery. Please try again.');
  }
};
