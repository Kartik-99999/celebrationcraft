// api/razorpay-webhook.js
// Vercel Serverless Function — receives Razorpay webhook events.
// Authenticity: mandatory HMAC-SHA256 check of the RAW request body against
// the x-razorpay-signature header (RAZORPAY_WEBHOOK_SECRET). No signature,
// no processing. Events are deduplicated by event id (replay protection).
'use strict';

const crypto = require('node:crypto');
const lib = require('./_lib');
const store = require('./_orders');


function readRawBody(req) {
  return new Promise((resolve, reject) => {
    // @vercel/node restores the byte stream and installs a lazy body parser.
    // Do not access that getter: JSON parsing loses the signed bytes.
    const descriptor = Object.getOwnPropertyDescriptor(req, 'body');
    const body = descriptor && !descriptor.get ? descriptor.value : undefined;
    if (typeof body === 'string') return resolve(Buffer.from(body, 'utf8'));
    if (Buffer.isBuffer(body)) return resolve(body);
    if (body && typeof body === 'object') {
      // Body was already parsed (dev/test harness): re-serialize is NOT
      // byte-identical, so only accept when explicitly allowed (tests).
      if (process.env.ALLOW_PARSED_WEBHOOK_BODY === 'true') {
        return resolve(Buffer.from(JSON.stringify(body), 'utf8'));
      }
      return reject(new Error('raw body required'));
    }
    if (typeof req.on !== 'function' || (!descriptor?.get && (req.readableEnded || req.destroyed))) {
      return reject(new Error('raw body required'));
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handler(req, res) {
  lib.setCors(res, req, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'razorpay-webhook', 300, 60 * 1000)) return;
  if (!store.requireDurableStore(res)) return;

  let raw;
  try {
    raw = await readRawBody(req);
  } catch (err) {
    return lib.fail(res, 400, 'Invalid webhook payload.');
  }
  const signature = req.headers && (req.headers['x-razorpay-signature'] || req.headers['X-Razorpay-Signature']);
  if (!lib.verifyWebhookSignature(raw, signature)) {
    return lib.fail(res, 401, 'Invalid webhook signature.');
  }

  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch (_) {
    return lib.fail(res, 400, 'Invalid webhook payload.');
  }
  if (!event || typeof event.event !== 'string' || !lib.isStr(event.event, 64)) {
    return lib.fail(res, 400, 'Invalid webhook payload.');
  }

  // Deduplicate only *completed* events, never reserve before a write that
  // can fail. Use a signed body ID or a digest of the original signed bytes.
  const eventId = typeof event.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(event.id)
    ? event.id : 'raw_' + crypto.createHash('sha256').update(raw).digest('hex');
  const name = event.event;
  const payment = event.payload?.payment?.entity;
  const order = event.payload?.order?.entity;
  const refund = event.payload?.refund?.entity;
  const retry = () => lib.fail(res, 503, 'Webhook processing is temporarily unavailable.');
  const processed = async () => {
    // markEventSeen must throw on failure; no acknowledgment until durable.
    await store.markEventSeen(eventId);
    return res.status(200).json({ received: true });
  };
  try {
    if (await store.isEventSeen(eventId, { strict: true })) {
      return res.status(200).json({ received: true, deduplicated: true });
    }
    if (name === 'payment.captured' || (name === 'order.paid' && payment?.status === 'captured')) {
      const rzpOrderId = payment?.order_id;
      const rzpPaymentId = payment?.id;
      if (!lib.isRzpId(rzpOrderId, 'order') || !lib.isRzpId(rzpPaymentId, 'pay') ||
          payment.status !== 'captured' || payment.currency !== 'INR' ||
          (name === 'order.paid' && order?.id !== rzpOrderId)) return await processed();
      const rec = await store.findByRzpOrderId(rzpOrderId, { strict: true });
      if (rec && ['created', 'failed', 'cancelled'].includes(rec.status)) {
        const amount = Number(rec.amount_paise);
        if (!Number.isSafeInteger(amount) || amount <= 0 || Number(payment.amount) !== amount) {
          const result = await store.update(rec.id, { status: 'failed', failure_reason: 'webhook_amount_mismatch' },
            'webhook_rejected', [rec.status]);
          if (!result) return retry();
        } else if (await store.claimPaymentId(rzpPaymentId, rec.id)) {
          const result = await store.update(rec.id, {
            status: 'paid', payment_id: rzpPaymentId,
            paid_at: rec.paid_at || new Date().toISOString(), webhook_event: name,
          }, 'webhook_paid', ['created', 'failed', 'cancelled']);
          if (!result) return retry(); // concurrent transition: re-read on retry
        }
      }
    } else if (name === 'payment.failed' && lib.isRzpId(payment?.order_id, 'order')) {
      const rec = await store.findByRzpOrderId(payment.order_id, { strict: true });
      if (rec && ['created', 'cancelled'].includes(rec.status)) {
        const result = await store.update(rec.id, {
          status: 'failed', failure_reason: 'webhook_payment_failed',
          failure_detail: lib.isStr(payment.error_description, 300) ? payment.error_description : '',
        }, 'webhook_failed', [rec.status]);
        if (!result) return retry();
      }
    } else if (['refund.created', 'refund.processed', 'refund.failed'].includes(name) &&
               lib.isRzpId(refund?.payment_id, 'pay')) {
      const rec = await store.findByPaymentId(refund.payment_id, { strict: true });
      if (rec && rec.status !== 'refunded') {
        const patch = name === 'refund.processed'
          ? { status: 'refunded', refund_id: refund.id || '', refunded_at: new Date().toISOString() }
          : { refund_status: name === 'refund.created' ? 'processing' : 'failed' };
        const result = await store.update(rec.id, patch, 'webhook_refund', [rec.status]);
        if (!result) return retry();
      }
    }
    // Authorized-only, unsupported or unrelated merchant events cannot grant
    // rights. A completed matching state change is idempotent on redelivery.
    return await processed();
  } catch (err) {
    console.error('[api] webhook processing error:', err && err.message);
    return retry();
  }
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
