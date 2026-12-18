// api/create-order.js
// Vercel Serverless Function — creates a Razorpay order.
// Server is the price authority: client sends template + coupon, never amount.
// Idempotent: send Idempotency-Key header (or body.idempotency_key); retries
// with the same key return the SAME order without minting a duplicate.
// Zero-value path: a coupon that brings the total to exactly Rs 0 returns a
// signed free-claim token instead of a Razorpay order (Razorpay rejects 0).
'use strict';

const crypto = require('crypto');
const lib = require('./_lib');
const store = require('./_orders');
const db = require('./_db');
// NOTE: razorpay is required lazily inside the handler so input validation
// and price rejection paths never depend on the SDK being loaded.

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');

  // Rate limit: 20 order mints / IP / minute
  if (!await lib.enforceRateLimit(req, res, 'create-order', 20, 60 * 1000)) return;

  // Test/prod separation: fail closed on missing keys or test keys in prod.
  const env = lib.assertKeyEnv();
  if (!env.ok) return lib.fail(res, 503, env.error);

  // Production must never fork paid state across file-backed instances.
  if (!store.requireDurableStore(res)) return;

  let releaseCreation;
  try {
    const body = req.body || {};
    const { templateFile, template, name, occasion, coupon, amount_expected } = body;

    // ── Input schema validation ──
    const tmplFile = templateFile || template;
    if (tmplFile !== undefined && !lib.isStr(tmplFile, 64)) {
      return lib.fail(res, 400, 'Invalid template.');
    }
    if (coupon !== undefined && coupon !== '' && !lib.isStr(coupon, 32)) {
      return lib.fail(res, 400, 'Invalid coupon.');
    }
    if (name !== undefined && !lib.isStr(name, 120)) {
      return lib.fail(res, 400, 'Invalid name.');
    }
    if (occasion !== undefined && !lib.isStr(occasion, 64)) {
      return lib.fail(res, 400, 'Invalid occasion.');
    }
    const idemKey = lib.idemKeyFrom(req, body);
    if (idemKey === null) {
      return lib.fail(res, 400, 'Invalid idempotency key.');
    }

    // ── Server-side price authority ──
    const base = lib.basePriceFor(tmplFile);
    if (base === null) {
      return lib.fail(res, 400, 'Unknown template. Please pick a valid template.');
    }

    // ── Duplicate prevention FIRST: replays return the stored response
    // without re-claiming (and burning) a limited coupon use ──
    if (idemKey) {
      releaseCreation = await store.reserveCreation(idemKey);
      if (!releaseCreation) {
        res.setHeader('Retry-After','2');
        return lib.fail(res, 409, 'This order is still being created. Please retry in a moment.');
      }
      const prior = await store.findByIdempotencyKey(idemKey);
      if (prior && prior.response) {
        return res.status(200).json({ ...prior.response, deduplicated: true });
      }
    }

    // ── Coupon: Postgres claim when available (atomic active/expiry/limit
    // enforcement), else the static dev table. A lost insert race can burn
    // one spare use; size single-use limits with headroom (documented). ──
    let d;
    if (coupon && db.dbEnabled()) {
      let claimed;
      try {
        claimed = await db.claimCoupon(coupon);
      } catch (err) {
        return lib.serverError(res, err, 'Coupon check failed. Please try again.');
      }
      if (!claimed.ok) return lib.fail(res, 400, claimed.error);
      d = db.discountFromCoupon(claimed.coupon, base);
    } else {
      d = lib.discountFor(coupon, base);
      if (d.error) return lib.fail(res, 400, d.error);
    }
    const finalAmount = base - d.discount;

    // If client sent an expected total, it must match the server computation.
    if (amount_expected !== undefined && Number(amount_expected) !== finalAmount) {
      return lib.fail(res, 400, 'Price mismatch. Please refresh and try again.');
    }

    const safeName = lib.isStr(name, 120) ? name : '';
    const safeOccasion = lib.isStr(occasion, 64) ? occasion : '';

    // ── Zero-value path: free order via signed claim token (no Razorpay) ──
    if (finalAmount === 0) {
      const localId = `cc_${crypto.randomUUID()}`;
      const claimToken = lib.signToken('free-claim', {
        local_order_id: localId,
        coupon: d.code || '',
        template: tmplFile,
      }, 30 * 60 * 1000); // 30 min to claim
      const response = {
        free: true,
        local_order_id: localId,
        claim_token: claimToken,
        base_amount: base,
        discount: d.discount,
        coupon: d.code || null,
        mode: env.mode,
      };
      try {
        await store.create({
          id: localId,
          rzp_order_id: '',
          payment_id: '',
          status: 'created',
          method: 'free_coupon',
          amount_rs: 0,
          amount_paise: 0,
          currency: 'INR',
          template: tmplFile,
          coupon: d.code || '',
          customer_name: safeName,
          occasion: safeOccasion,
          mode: env.mode,
          idempotency_key: idemKey || '',
          response,
          created_at: new Date().toISOString(),
        });
      } catch (err) {
        // Lost a concurrent-insert race: replay the winner's stored response.
        if (err && err.code === 'ORDER_CONFLICT' && err.conflictRecord && err.conflictRecord.response) {
          return res.status(200).json({ ...err.conflictRecord.response, deduplicated: true });
        }
        throw err;
      }
      return res.status(200).json(response);
    }

    // Non-zero totals below the minimum cannot be charged.
    if (finalAmount < lib.MIN_CHARGE) {
      return lib.fail(res, 400, 'This coupon brings the total below the minimum payable amount.');
    }

    const Razorpay = require('razorpay');
    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });

    const localId = `cc_${crypto.randomUUID()}`;
    const order = await razorpay.orders.create({
      amount: finalAmount * 100, // paise
      currency: 'INR',
      receipt: localId,
      notes: {
        template: lib.isStr(tmplFile, 64) ? tmplFile : 'unknown',
        customer_name: safeName,
        occasion: safeOccasion,
        coupon: d.code || '',
        product: 'CelebrationCraft',
      },
    });

    const response = {
      order_id: order.id,
      local_order_id: localId,
      amount: order.amount,
      currency: order.currency,
      base_amount: base,
      discount: d.discount,
      coupon: d.code || null,
      mode: env.mode,
      key: process.env.RAZORPAY_KEY_ID, // public key only — safe for frontend
    };
    // Persist BEFORE responding so verify/webhook can reconcile amounts.
    try {
      await store.create({
        id: localId,
        rzp_order_id: order.id,
        payment_id: '',
        status: 'created',
        method: 'razorpay',
        amount_rs: finalAmount,
        amount_paise: order.amount,
        currency: order.currency || 'INR',
        template: tmplFile,
        coupon: d.code || '',
        customer_name: safeName,
        occasion: safeOccasion,
        mode: env.mode,
        idempotency_key: idemKey || '',
        response,
        created_at: new Date().toISOString(),
      });
    } catch (err) {
      // Lost a concurrent-insert race: replay the winner's stored response.
      // (The extra Razorpay order is harmless: only the stored order_id can verify.)
      if (err && err.code === 'ORDER_CONFLICT' && err.conflictRecord && err.conflictRecord.response) {
        return res.status(200).json({ ...err.conflictRecord.response, deduplicated: true });
      }
      throw err;
    }

    return res.status(200).json(response);
  } catch (err) {
    return lib.serverError(res, err, 'Order creation failed. Please try again.');
  } finally {
    if(releaseCreation) try { await releaseCreation(); } catch (_) { /* bounded Redis lease expires */ }
  }
};
