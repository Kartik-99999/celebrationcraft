// api/verify-payment.js
// Vercel Serverless Function — verifies Razorpay payment signature.
// Frontend must call this after checkout.js success and mark paid ONLY on {verified:true}.
//
// Verification is strict and multi-layered:
//   1. Timing-safe HMAC-SHA256 of "order_id|payment_id" (mandatory).
//   2. payment_id replay / duplicate protection (memory + persistent UNIQUE).
//   3. Amount/status reconciliation against Razorpay order + payment fetch:
//      payment must belong to the order, amounts must match, currency INR,
//      payment status captured/authorized, and the server-persisted expected
//      amount (when present) must match. Mismatch => verified:false.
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
    if (!sigOk) {
      await store.update(await localIdFor(razorpay_order_id), { status: 'failed', failure_reason: 'bad_signature' }, 'verify_rejected').catch(() => null);
      return res.status(400).json({ verified: false, error: 'Payment verification failed.' });
    }

    // ── 2. Replay / duplicate protection (memory + persistent UNIQUE) ──
    if (!lib.claimPaymentId(razorpay_payment_id)) {
      return res.status(409).json({ verified: false, error: 'This payment was already verified.' });
    }
    const localId = await localIdFor(razorpay_order_id);
    if (localId && !(await store.claimPaymentId(razorpay_payment_id, localId))) {
      return res.status(409).json({ verified: false, error: 'This payment was already verified.' });
    }

    // ── 3. Amount/status reconciliation with Razorpay ──
    const [rzpOrder, rzpPayment] = await Promise.all([
      rzpGet(`/orders/${encodeURIComponent(razorpay_order_id)}`),
      rzpGet(`/payments/${encodeURIComponent(razorpay_payment_id)}`),
    ]);
    const fail = async (reason) => {
      if (localId) await store.update(localId, { status: 'failed', failure_reason: reason }, 'verify_rejected').catch(() => null);
      return res.status(400).json({ verified: false, error: 'Payment verification failed.' });
    };
    if (!rzpOrder || !rzpPayment) {
      return fail('reconciliation_unavailable'); // fail closed when Razorpay cannot confirm
    }
    if (rzpPayment.order_id !== razorpay_order_id) return fail('payment_order_mismatch');
    if (rzpPayment.currency !== 'INR' || (rzpOrder.currency && rzpOrder.currency !== 'INR')) {
      return fail('currency_mismatch');
    }
    if (Number(rzpPayment.amount) !== Number(rzpOrder.amount)) return fail('amount_mismatch');
    if (rzpOrder.amount_paid !== undefined && Number(rzpOrder.amount_paid) <= 0 && rzpOrder.status === 'paid') {
      return fail('zero_paid');
    }
    if (!['captured', 'authorized'].includes(rzpPayment.status)) return fail(`payment_${rzpPayment.status || 'unknown'}`);
    // Defense in depth: persisted expected amount (minted by create-order) must match.
    const persisted = localId ? await store.findById(localId) : null;
    if (persisted && persisted.amount_paise !== undefined && Number(persisted.amount_paise) !== Number(rzpOrder.amount)) {
      return fail('expected_amount_mismatch');
    }
    if (persisted && persisted.status === 'paid') {
      return res.status(409).json({ verified: false, error: 'This payment was already verified.' });
    }

    // ── 4. Persist paid state + mint signed entitlement ──
    if (localId) {
      await store.update(localId, {
        status: 'paid',
        payment_id: razorpay_payment_id,
        paid_at: new Date().toISOString(),
        rzp_status: rzpPayment.status,
      }, 'verified_paid').catch(() => null);
    }
    const entitlement = lib.signToken('entitlement', {
      order_id: razorpay_order_id,
      local_order_id: localId || '',
      payment_id: razorpay_payment_id,
      amount_paise: Number(rzpOrder.amount),
      mode: env.mode,
    }, 72 * 60 * 60 * 1000); // 72h to generate + download

    return res.status(200).json({
      verified: true,
      order_id: razorpay_order_id,
      payment_id: razorpay_payment_id,
      amount_paise: Number(rzpOrder.amount),
      mode: env.mode,
      entitlement,
    });
  } catch (err) {
    console.error('[api] verify-payment error:', err && err.message);
    return res.status(500).json({ verified: false, error: 'Verification failed. Please try again.' });
  }
};

async function localIdFor(rzpOrderId) {
  try {
    const rec = await store.findByRzpOrderId(rzpOrderId);
    return rec ? rec.id : '';
  } catch (_) {
    return '';
  }
}
