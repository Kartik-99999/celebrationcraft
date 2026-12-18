// api/order-status.js
// Paid-rights gate for generator.html: answers "has this order paid?" from
// the SERVER store. Accepts either a signed entitlement token or the
// (order_id, payment_id) pair. Read-only: never mutates, never mints rights.
// paid === true ONLY when the server store says status === 'paid'.
'use strict';

const lib = require('./_lib');
const store = require('./_orders');
const db = require('./_db');
const wa = require('./_wa');

function featuresFor(rec) {
  const publishing = Boolean(rec.template && rec.template !== 'custom' && db.dbEnabled());
  const configured = Boolean((process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_FROM)
    || (process.env.META_WA_TOKEN && process.env.META_PHONE_NUMBER_ID));
  return { publishing, delivery: publishing && (wa.mockMode() || (process.env.VERCEL_ENV !== 'preview' && rec.mode === 'live' && configured)) };
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'order-status', 60, 60 * 1000)) return;
  if (!store.requireDurableStore(res)) return;

  try {
    const body = req.body || {};
    const { order_id, payment_id, entitlement } = body;

    // Path 1: signed entitlement token (issued by verify / free-claim).
    if (typeof entitlement === 'string' && entitlement) {
      const tok = lib.verifyToken(entitlement, 'entitlement');
      if (tok && tok.order_id) {
        const rec = tok.local_order_id
          ? await store.findById(tok.local_order_id)
          : await store.findByRzpOrderId(tok.order_id);
        // Token alone is not enough: store must still say paid (covers refunds).
        if (rec && rec.status === 'paid' && rec.payment_id && rec.payment_id === tok.payment_id) {
          return res.status(200).json({ paid: true, status: 'paid', order_id: tok.order_id, mode: rec.mode || null, features:featuresFor(rec) });
        }
        return res.status(200).json({ paid: false, status: rec ? rec.status : 'unknown' });
      }
      return res.status(200).json({ paid: false, status: 'unknown' });
    }

    // Path 2: unguessable (order_id, payment_id) pair from the success handoff.
    if (typeof order_id !== 'string' || typeof payment_id !== 'string') {
      return res.status(200).json({ paid: false, status: 'unknown' });
    }
    let rec = null;
    if (lib.isRzpId(order_id, 'order') && lib.isRzpId(payment_id, 'pay')) {
      rec = await store.findByRzpOrderId(order_id);
    } else if (order_id.startsWith('cc_') && payment_id.startsWith('free_')) {
      rec = await store.findById(order_id);
    } else {
      return res.status(200).json({ paid: false, status: 'unknown' });
    }
    if (!rec || rec.payment_id !== payment_id || rec.status !== 'paid') {
      return res.status(200).json({ paid: false, status: rec ? rec.status : 'unknown' });
    }
    return res.status(200).json({ paid: true, status: 'paid', order_id, mode: rec.mode || null });
  } catch (err) {
    return lib.serverError(res, err, 'Status check failed. Please try again.');
  }
};
