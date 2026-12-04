// api/delivery-status.js — honest delivery tracking for customers + admin.
// Customers see ONLY their own order's rows (entitlement). Admins may query
// any order_id. Mock-provider rows are returned with provider=mock AND
// test_mode=true so UIs can never display them as real deliveries.
'use strict';

const lib = require('./_lib');
const db = require('./_db');
const sites = require('./_sites');

function shape(row) {
  const testMode = row.provider === 'mock';
  return {
    delivery_id: row.id,
    status: testMode && (row.status === 'sent' || row.status === 'delivered') ? 'sent_test_mode' : row.status,
    provider: row.provider,
    test_mode: testMode,
    attempts: row.attempts,
    updated_at: row.updated_at,
    // Recipient masked: first 6 chars only.
    recipient_masked: typeof row.recipient === 'string' ? row.recipient.slice(0, 6) + '****' : null,
  };
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'delivery-status', 30, 60 * 1000)) return;
  if (!db.dbEnabled()) return lib.fail(res, 501, 'Delivery tracking is not configured.');

  try {
    const body = req.body || {};
    let orderId = null;
    if (typeof body.entitlement === 'string' && body.entitlement) {
      const order = await sites.paidOrderFor(body.entitlement);
      if (!order) return lib.fail(res, 403, 'Delivery status requires the paid order.');
      orderId = order.id;
    } else if (typeof body.order_id === 'string' && body.order_id) {
      if (!lib.requireAdmin(req, res)) return;
      orderId = body.order_id;
    } else {
      return lib.fail(res, 400, 'Missing order reference.');
    }
    const { rows } = await db.select('deliveries', {
      filters: [`order_id=eq.${encodeURIComponent(orderId)}`],
      order: 'created_at.desc', limit: 20,
    });
    return res.status(200).json({ ok: true, order_id: orderId, deliveries: rows.map(shape) });
  } catch (err) {
    return lib.serverError(res, err, 'Status check failed. Please try again.');
  }
};
