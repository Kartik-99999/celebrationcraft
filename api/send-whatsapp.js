// api/send-whatsapp.js
// Vercel Serverless Function — sends WhatsApp delivery message.
// ADMIN ONLY: requires a valid admin session token. Message is templated
// server-side; callers supply data fields, never free-form message text.
'use strict';

const lib = require('./_lib');

function digits(v) {
  return String(v || '').replace(/\D/g, '');
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');

  // ── Auth first: admin session required ──
  if (!lib.requireAdmin(req, res)) return;

  // Rate limit: 10 sends / IP / minute (paid endpoint)
  if (!lib.enforceRateLimit(req, res, 'send-whatsapp', 10, 60 * 1000)) return;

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
    const safeName = lib.escHtml(customer_name || 'there').slice(0, 120);
    const safeTmpl = lib.escHtml(template_name || 'your celebration site').slice(0, 120);
    const safeOrder = lib.escHtml(order_id).slice(0, 64);
    const safeUrl = site_url || `https://celebrationcraft.in/site/${encodeURIComponent(order_id)}`;
    const message =
      `Hello ${safeName}!\n\nYour CelebrationCraft website is ready!\n\n` +
      `Order: ${safeOrder}\nTemplate: ${safeTmpl}\n\nView your site:\n${safeUrl}\n\n` +
      `— CelebrationCraft Team\ncelebrationcraft.in`;

    // ── OPTION A: Twilio WhatsApp API ──
    if (process.env.TWILIO_ACCOUNT_SID) {
      try {
        const accountSid = process.env.TWILIO_ACCOUNT_SID;
        const authToken = process.env.TWILIO_AUTH_TOKEN;
        const fromNumber = process.env.TWILIO_WHATSAPP_FROM;
        const response = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
          {
            method: 'POST',
            headers: {
              Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({
              From: fromNumber,
              To: `whatsapp:+${toDigits}`,
              Body: message,
            }),
          }
        );
        if (response.ok) return res.status(200).json({ sent: true, provider: 'twilio' });
        console.error('[api] Twilio send failed:', response.status);
      } catch (err) {
        console.error('[api] Twilio error:', err && err.message);
      }
    }

    // ── OPTION B: Meta Cloud API ──
    if (process.env.META_WA_TOKEN) {
      try {
        const response = await fetch(
          `https://graph.facebook.com/v19.0/${process.env.META_PHONE_NUMBER_ID}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${process.env.META_WA_TOKEN}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              to: toDigits,
              type: 'text',
              text: { body: message },
            }),
          }
        );
        if (response.ok) return res.status(200).json({ sent: true, provider: 'meta' });
        console.error('[api] Meta WA send failed:', response.status);
      } catch (err) {
        console.error('[api] Meta WA error:', err && err.message);
      }
    }

    // ── FALLBACK: wa.me link (manual) ──
    const waUrl = `https://wa.me/${toDigits}?text=${encodeURIComponent(message)}`;
    return res.status(200).json({ sent: false, fallback_url: waUrl, message: 'No WA provider configured — use fallback URL' });
  } catch (err) {
    return lib.serverError(res, err, 'Message send failed. Please try again.');
  }
};
