// api/payment-event.js
// Tracks client-observed terminal outcomes that Razorpay webhooks may never
// send: modal dismissed (cancelled) and checkout-reported failure (failed).
// This endpoint can ONLY record failure/cancel — it can never mark paid,
// never upgrades status, and never downgrades a paid order.
'use strict';

const lib = require('./_lib');
const store = require('./_orders');

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'payment-event', 30, 60 * 1000)) return;
  if (!store.requireDurableStore(res)) return;

  try {
    const body = req.body || {};
    const { razorpay_order_id, local_order_id, outcome, reason } = body;

    if (outcome !== 'failed' && outcome !== 'cancelled') {
      return lib.fail(res, 400, 'Invalid outcome.');
    }
    if (reason !== undefined && !lib.isStr(reason, 300)) {
      return lib.fail(res, 400, 'Invalid reason.');
    }
    let rec = null;
    if (razorpay_order_id !== undefined) {
      if (!lib.isRzpId(razorpay_order_id, 'order')) return lib.fail(res, 400, 'Invalid order reference.');
      rec = await store.findByRzpOrderId(razorpay_order_id, { strict: true });
    } else if (local_order_id !== undefined) {
      if (!lib.isStr(local_order_id, 64)) return lib.fail(res, 400, 'Invalid order reference.');
      rec = await store.findById(local_order_id, { strict: true });
    } else {
      return lib.fail(res, 400, 'Order reference required.');
    }

    // Unknown order: acknowledge (client may retry create) without storing PII.
    if (!rec) return res.status(200).json({ recorded: true });
    // Paid orders are final — failure/cancel reports must never downgrade.
    if (!['created', 'cancelled', 'failed'].includes(rec.status)) {
      return res.status(200).json({ recorded: true, status: rec.status });
    }
    const updated = await store.update(rec.id, {
      status: outcome,
      failure_reason: outcome === 'failed' ? 'client_reported_failure' : 'cancelled_by_user',
      failure_detail: lib.isStr(reason, 300) ? reason : '',
    }, `client_${outcome}`, [rec.status]);
    const status = updated?.status || (await store.findById(rec.id, { strict: true }))?.status;
    return res.status(200).json({ recorded: true, ...(status ? { status } : {}) });
  } catch (err) {
    return lib.serverError(res, err, 'Could not record outcome. Please try again.');
  }
};
