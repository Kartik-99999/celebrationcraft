// api/razorpay-webhook.js
// Vercel Serverless Function — receives Razorpay webhook events.
// Authenticity: mandatory HMAC-SHA256 check of the RAW request body against
// the x-razorpay-signature header (RAZORPAY_WEBHOOK_SECRET). No signature,
// no processing. Events are deduplicated by event id (replay protection).
'use strict';

const lib = require('./_lib');
const store = require('./_orders');

// Vercel: keep the raw body so the HMAC check is exact.
module.exports.config = { api: { bodyParser: false } };

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (typeof req.body === 'string') return resolve(Buffer.from(req.body, 'utf8'));
    if (Buffer.isBuffer(req.body)) return resolve(req.body);
    if (req.body && typeof req.body === 'object') {
      // Body was already parsed (dev/test harness): re-serialize is NOT
      // byte-identical, so only accept when explicitly allowed (tests).
      if (process.env.ALLOW_PARSED_WEBHOOK_BODY === 'true') {
        return resolve(Buffer.from(JSON.stringify(req.body), 'utf8'));
      }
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

  // Replay protection: atomic claim, so concurrent redelivery of the same
  // event id processes exactly once even across serverless instances.
  const eventId = typeof event.id === 'string' ? event.id : '';
  if (eventId && !(await store.claimEvent(eventId))) {
    return res.status(200).json({ received: true, deduplicated: true });
  }

  const name = event.event;
  const payload = (event.payload && event.payload.payment && event.payload.payment.entity)
    || (event.payload && event.payload.order && event.payload.order.entity)
    || (event.payload && event.payload.refund && event.payload.refund.entity)
    || {};
  const rzpOrderId = typeof payload.order_id === 'string' ? payload.order_id
    : (name.startsWith('order.') && typeof payload.id === 'string' ? payload.id : '');
  const rzpPaymentId = typeof payload.id === 'string' && name.startsWith('payment.') ? payload.id
    : (typeof payload.payment_id === 'string' ? payload.payment_id : '');

  try {
    if ((name === 'payment.captured' || name === 'payment.authorized' || name === 'order.paid') && rzpOrderId) {
      const rec = await store.findByRzpOrderId(rzpOrderId);
      if (rec && rec.status !== 'paid') {
        // Reconcile amount before trusting the event.
        const amt = payload.amount !== undefined ? Number(payload.amount) : NaN;
        if (Number.isFinite(amt) && rec.amount_paise !== undefined && amt !== Number(rec.amount_paise)) {
          await store.update(rec.id, { status: 'failed', failure_reason: 'webhook_amount_mismatch' }, 'webhook_rejected');
        } else {
          await store.update(rec.id, {
            status: 'paid',
            payment_id: rzpPaymentId || rec.payment_id || '',
            paid_at: rec.paid_at || new Date().toISOString(),
            webhook_event: name,
          }, 'webhook_paid');
        }
      }
    } else if (name === 'payment.failed' && rzpOrderId) {
      const rec = await store.findByRzpOrderId(rzpOrderId);
      if (rec && rec.status !== 'paid') {
        await store.update(rec.id, {
          status: 'failed',
          failure_reason: 'webhook_payment_failed',
          failure_detail: lib.isStr(payload.error_description, 300) ? payload.error_description : '',
        }, 'webhook_failed');
      }
    } else if ((name === 'refund.created' || name === 'refund.processed' || name === 'refund.failed') && rzpPaymentId) {
      const rec = await store.findByPaymentId(rzpPaymentId);
      if (rec) {
        const patch = name === 'refund.processed'
          ? { status: 'refunded', refund_id: payload.id || '', refunded_at: new Date().toISOString() }
          : { refund_status: name === 'refund.created' ? 'processing' : 'failed' };
        await store.update(rec.id, patch, 'webhook_refund');
      }
    }
    // Unknown events: acknowledged but ignored (never an error, never paid).
  } catch (err) {
    console.error('[api] webhook processing error:', err && err.message);
  }

  return res.status(200).json({ received: true });
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
