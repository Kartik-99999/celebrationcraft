// api/verify-payment.js
// Vercel Serverless Function — verifies Razorpay payment signature.
// Frontend must call this after checkout.js success and mark paid ONLY on {verified:true}.
//
// Verification is strict and multi-layered:
//   1. Timing-safe HMAC-SHA256 of "order_id|payment_id" (mandatory).
//   2. Match a server-created order and reconcile its captured payment.
//   3. Amount/status reconciliation against Razorpay order + payment fetch:
//      payment must belong to the order, amounts must match, currency INR,
//      payment status captured, and the server-persisted expected
//      amount must match. Mismatch => verified:false.
//   4. Persist paid state server-side; return a signed entitlement token.
'use strict';

const crypto = require('crypto');
const lib = require('./_lib');
const store = require('./_orders');

function rzpAuth() {
  return 'Basic ' + Buffer.from(
    `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`
  ).toString('base64');
}

async function rzpGet(pathname) {
  const resp = await fetch(`https://api.razorpay.com/v1${pathname}`, {
    headers: { Authorization: rzpAuth() },
  });
  if (!resp.ok) return null;
  try {
    return await resp.json();
  } catch (_) {
    return null;
  }
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ verified: false, error: 'Method not allowed.' });

  // Rate limit: 30 verifications / IP / minute
  if (!await lib.enforceRateLimit(req, res, 'verify-payment', 30, 60 * 1000)) {
    return res.status(429).json({ verified: false, error: 'Too many requests. Please try again shortly.' });
  }

  const env = lib.assertKeyEnv();
  if (!env.ok) {
    return res.status(503).json({ verified: false, error: env.error });
  }

  // Production must never verify against a forked file-backed store.
  if (store.isProd() && store.storeMode() === 'file') {
    console.error('[verify-payment] FATAL: production verify with file-backed store; refusing');
    return res.status(503).json({ verified: false, error: 'Payments are temporarily unavailable. Please try again shortly.' });
  }

  try {
    const body = req.body || {};
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body;

    // ── Input schema validation ──
    if (!lib.isRzpId(razorpay_order_id, 'order')) {
      return res.status(400).json({ verified: false, error: 'Invalid order reference.' });
    }
    if (!lib.isRzpId(razorpay_payment_id, 'pay')) {
      return res.status(400).json({ verified: false, error: 'Invalid payment reference.' });
    }
    if (!lib.isHex(razorpay_signature, 64)) {
      return res.status(400).json({ verified: false, error: 'Invalid signature.' });
    }

    // ── 1. Mandatory timing-safe HMAC verification ──
    const expected = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest();
    const provided = Buffer.from(razorpay_signature, 'hex');
    const sigOk = provided.length === expected.length && crypto.timingSafeEqual(expected, provided);
    const fail = (status = 400, error = 'Payment verification failed.') =>
      res.status(status).json({ verified: false, error });
    const retry = (status = 503) => res.status(status).json({
      verified: false, retryable: true,
      error: 'Payment could not be confirmed yet. Retry verification before paying again.',
    });
    if (!sigOk) return fail();

    const persisted = await store.findByRzpOrderId(razorpay_order_id, { strict: true });
    if (!persisted || persisted.rzp_order_id !== razorpay_order_id || persisted.mode !== env.mode) return fail();
    if (['refunded', 'expired'].includes(persisted.status)) return fail(409, 'This order can no longer be verified.');
    if (persisted.status === 'paid' && persisted.payment_id !== razorpay_payment_id) {
      return fail(409, 'This order already has a different verified payment.');
    }

    // A callback retry must still have valid proof and current provider state.
    // Do not reserve a payment ID or write a failure while Razorpay is unavailable.
    const [rzpOrder, rzpPayment] = await Promise.all([
      rzpGet(`/orders/${encodeURIComponent(razorpay_order_id)}`),
      rzpGet(`/payments/${encodeURIComponent(razorpay_payment_id)}`),
    ]);
    if (!rzpOrder || !rzpPayment) return retry();
    const amount = Number(persisted.amount_paise);
    if (!Number.isSafeInteger(amount) || amount <= 0 || rzpOrder.id !== razorpay_order_id ||
        rzpPayment.id !== razorpay_payment_id || rzpPayment.order_id !== razorpay_order_id ||
        rzpOrder.currency !== 'INR' || rzpPayment.currency !== 'INR' ||
        amount !== Number(rzpOrder.amount) || amount !== Number(rzpPayment.amount)) return fail();
    if (rzpPayment.status === 'authorized') return retry(202);
    if (rzpPayment.status !== 'captured') {
      if (rzpPayment.status === 'failed' && ['created', 'cancelled'].includes(persisted.status)) {
        await store.update(persisted.id, { status: 'failed', failure_reason: 'payment_failed' },
          'verify_rejected', [persisted.status]);
      }
      return fail();
    }
    if (rzpOrder.status !== 'paid' || Number(rzpOrder.amount_paid) !== amount) return retry(202);

    // Persistence decides cross-order uniqueness, but accepts repeated proof
    // for the same order. Never sign an entitlement based on a failed write.
    if (!(await store.claimPaymentId(razorpay_payment_id, persisted.id))) {
      return fail(409, 'This payment is attached to another order.');
    }
    if (persisted.status !== 'paid') {
      await store.update(persisted.id, {
        status: 'paid',
        payment_id: razorpay_payment_id,
        paid_at: new Date().toISOString(),
        rzp_status: 'captured',
      }, 'verified_paid', ['created', 'cancelled', 'failed']);
    }
    const confirmed = await store.findById(persisted.id, { strict: true });
    if (!confirmed || confirmed.status !== 'paid' || confirmed.payment_id !== razorpay_payment_id) return retry();
    const localId = confirmed.id;
    const entitlement = lib.signToken('entitlement', {
      order_id: razorpay_order_id,
      local_order_id: localId,
      payment_id: razorpay_payment_id,
      amount_paise: amount,
      mode: env.mode,
    }, 72 * 60 * 60 * 1000); // 72h to generate + download

    return res.status(200).json({
      verified: true,
      order_id: razorpay_order_id,
      payment_id: razorpay_payment_id,
      amount_paise: amount,
      mode: env.mode,
      entitlement,
    });
  } catch (err) {
    console.error('[api] verify-payment error:', err && err.message);
    return res.status(503).json({ verified: false, retryable: true, error: 'Payment could not be confirmed yet. Retry verification before paying again.' });
  }
};

