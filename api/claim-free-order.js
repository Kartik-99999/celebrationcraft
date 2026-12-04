// api/claim-free-order.js
// Exchanges a signed free-claim token (minted by /api/create-order when a
// coupon brings the total to exactly Rs 0) for a paid order + entitlement.
// No Razorpay involved. Token is HMAC-signed, single-order, 30-min expiry.
// Idempotent: re-claiming an already-paid free order returns success again.
'use strict';

const lib = require('./_lib');
const store = require('./_orders');

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ verified: false, error: 'Method not allowed.' });
  if (!await lib.enforceRateLimit(req, res, 'claim-free-order', 30, 60 * 1000)) {
    return res.status(429).json({ verified: false, error: 'Too many requests. Please try again shortly.' });
  }

  const env = lib.assertKeyEnv();
  if (!env.ok) {
    return res.status(503).json({ verified: false, error: env.error });
  }

  // Production must never mint free rights on a forked file-backed store.
  if (store.isProd() && store.storeMode() === 'file') {
    console.error('[claim-free-order] FATAL: production claim with file-backed store; refusing');
    return res.status(503).json({ verified: false, error: 'Orders are temporarily unavailable. Please try again shortly.' });
  }

  try {
    const body = req.body || {};
    const { claim_token } = body;
    if (typeof claim_token !== 'string' || !claim_token) {
      return res.status(400).json({ verified: false, error: 'Missing claim token.' });
    }
    const tok = lib.verifyToken(claim_token, 'free-claim');
    if (!tok || !tok.local_order_id) {
      return res.status(400).json({ verified: false, error: 'Invalid or expired claim.' });
    }

    const rec = await store.findById(tok.local_order_id);
    if (!rec || rec.method !== 'free_coupon' || Number(rec.amount_paise) !== 0) {
      return res.status(400).json({ verified: false, error: 'Invalid or expired claim.' });
    }
    if (rec.mode && rec.mode !== env.mode) {
      return res.status(400).json({ verified: false, error: 'Invalid or expired claim.' });
    }
    if (rec.status === 'paid') {
      // Idempotent success for retries (same claim, same order).
      return res.status(200).json({
        verified: true,
        order_id: rec.id,
        payment_id: rec.payment_id,
        free: true,
        entitlement: lib.signToken('entitlement', {
          order_id: rec.id,
          local_order_id: rec.id,
          payment_id: rec.payment_id,
          amount_paise: 0,
          mode: env.mode,
        }, 72 * 60 * 60 * 1000),
      });
    }
    if (rec.status !== 'created') {
      return res.status(400).json({ verified: false, error: 'This order can no longer be claimed.' });
    }

    const paymentId = `free_${rec.id.replace(/^cc_/, '')}`;
    await store.update(rec.id, {
      status: 'paid',
      payment_id: paymentId,
      paid_at: new Date().toISOString(),
    }, 'free_claimed');

    const entitlement = lib.signToken('entitlement', {
      order_id: rec.id,
      local_order_id: rec.id,
      payment_id: paymentId,
      amount_paise: 0,
      mode: env.mode,
    }, 72 * 60 * 60 * 1000);

    return res.status(200).json({
      verified: true,
      order_id: rec.id,
      payment_id: paymentId,
      free: true,
      entitlement,
    });
  } catch (err) {
    console.error('[api] claim-free-order error:', err && err.message);
    return res.status(500).json({ verified: false, error: 'Claim failed. Please try again.' });
  }
};
