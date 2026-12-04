// api/send-whatsapp.js
// Vercel Serverless Function — sends WhatsApp delivery message.
// ADMIN ONLY: requires a valid admin session token. Message is templated
// server-side; callers supply data fields, never free-form message text.
'use strict';

const lib = require('./_lib');
const wa = require('./_wa');

function digits(v) {
  return wa.digits(v);
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');

  // ── Auth first: admin session required ──
  if (!lib.requireAdmin(req, res)) return;

  // Rate limit: 10 sends / IP / minute (paid endpoint)
  if (!await lib.enforceRateLimit(req, res, 'send-whatsapp', 10, 60 * 1000)) return;

  try {
    const body = req.body || {};
    const { to, order_id, customer_name, template_name, site_url } = body;

    // ── Input schema validation ──
    const toDigits = digits(to);
    if (!/^\d{10,15}$/.test(toDigits)) {
      return lib.fail(res, 400, 'Invalid destination number.');
    }
    if (!lib.isStr(order_id, 64)) return lib.fail(res, 400, 'Invalid order reference.');
    if (customer_name !== undefined && !lib.isStr(customer_name, 120)) {
      return lib.fail(res, 400, 'Invalid customer name.');
    }
    if (template_name !== undefined && !lib.isStr(template_name, 120)) {
      return lib.fail(res, 400, 'Invalid template name.');
    }
    if (site_url !== undefined && !lib.isStr(site_url, 300)) {
      return lib.fail(res, 400, 'Invalid site URL.');
    }
    // site_url must be our own domain when provided (no open-redirect/payload links)
    if (site_url && !/^https:\/\/celebrationcraft\.in\/[\w\-/?=&%.]*$/.test(site_url)) {
      return lib.fail(res, 400, 'Invalid site URL.');
    }

    // ── Server-side templated message (no caller-controlled free text) ──
    const safeUrl = site_url || `https://celebrationcraft.in/site/${encodeURIComponent(order_id)}`;
    const message = wa.buildMessage({
      customerName: customer_name, templateName: template_name,
      orderId: order_id, siteUrl: safeUrl,
    });

    // Single-provider attempt (shared sender): Twilio -> Meta -> mock ->
    // manual fallback. No cross-provider fallthrough on failure, so a lost
    // response can never double-send the customer two messages.
    const result = await wa.sendViaProviders(toDigits, message);
    if (result.ok) return res.status(200).json({ sent: true, provider: result.provider });
    if (result.fallbackUrl) {
      return res.status(200).json({ sent: false, fallback_url: result.fallbackUrl, message: 'No WA provider configured — use fallback URL' });
    }
    console.error('[api] WhatsApp send failed:', result.provider, result.error);
    return res.status(502).json({ sent: false, error: 'Message could not be delivered. Please try again.' });
  } catch (err) {
    return lib.serverError(res, err, 'Message send failed. Please try again.');
  }
};
