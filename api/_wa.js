// api/_wa.js — shared WhatsApp provider sender (zero deps, Node 18+).
// Explicit mock -> Preview block -> Twilio -> Meta -> manual fallback.
// Used by api/send-whatsapp.js (immediate admin send) and
// api/delivery-run.js (queued customer sends). Never throws.
'use strict';

const crypto = require('crypto');

function digits(v) {
  return String(v || '').replace(/\D/g, '');
}

// Returns '+<digits>' E.164-ish or null.
function normalizeRecipient(v) {
  const d = digits(v);
  if (!/^\d{10,15}$/.test(d)) return null;
  return `+${d}`;
}

function buildMessage({ customerName, templateName, orderId, siteUrl }) {
  const name = String(customerName || 'there').slice(0, 120);
  const tmpl = String(templateName || 'your celebration site').slice(0, 120);
  const order = String(orderId || '').slice(0, 64);
  const url = String(siteUrl || '').slice(0, 300);
  // Never fabricate a link: when no verified published URL is supplied, say
  // where to find it instead of guessing /site/<order-id> (real ids differ).
  const linkBlock = url ? `View your site:\n${url}\n\n` : `Open your published link from the generator page to view it.\n\n`;
  return (
    `Hello ${name}!\n\nYour CelebrationCraft website is ready!\n\n` +
    `Order: ${order}\nTemplate: ${tmpl}\n\n${linkBlock}` +
    `— CelebrationCraft Team\ncelebrationcraft.in`
  );
}

function mockMode() {
  return process.env.WHATSAPP_MOCK === 'true';
}

// { ok, provider, providerMsgId, error, fallbackUrl }
async function sendViaProviders(toDigits, message) {
  if (mockMode()) return { ok:true, provider:'mock', providerMsgId:`mock-${crypto.randomUUID()}` };
  if (process.env.VERCEL_ENV === 'preview') {
    return { ok:false, provider:'none', error:'Real WhatsApp delivery is disabled in Preview.' };
  }
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_FROM) {
    try {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          From: process.env.TWILIO_WHATSAPP_FROM,
          To: `whatsapp:+${toDigits}`,
          Body: message,
        }),
      });
      const text = await resp.text();
      if (resp.ok) {
        let sidOut = '';
        try { sidOut = JSON.parse(text).sid || ''; } catch (_) { /* ignore */ }
        return { ok: true, provider: 'twilio', providerMsgId: sidOut.slice(0, 128) };
      }
      return { ok: false, provider: 'twilio', error: `twilio http ${resp.status}` };
    } catch (err) {
      return { ok: false, provider: 'twilio', error: `twilio: ${(err && err.message) || 'network error'}`.slice(0, 200) };
    }
  }
  if (process.env.META_WA_TOKEN && process.env.META_PHONE_NUMBER_ID) {
    try {
      const resp = await fetch(`https://graph.facebook.com/v19.0/${process.env.META_PHONE_NUMBER_ID}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.META_WA_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: toDigits, type: 'text', text: { body: message } }),
      });
      const text = await resp.text();
      if (resp.ok) {
        let mid = '';
        try { mid = ((JSON.parse(text).messages || [])[0] || {}).id || ''; } catch (_) { /* ignore */ }
        return { ok: true, provider: 'meta', providerMsgId: String(mid).slice(0, 128) };
      }
      return { ok: false, provider: 'meta', error: `meta http ${resp.status}` };
    } catch (err) {
      return { ok: false, provider: 'meta', error: `meta: ${(err && err.message) || 'network error'}`.slice(0, 200) };
    }
  }
  return {
    ok: false, provider: 'none',
    error: 'no provider configured',
    fallbackUrl: `https://wa.me/${toDigits}?text=${encodeURIComponent(message)}`,
  };
}

module.exports = { digits, normalizeRecipient, buildMessage, sendViaProviders, mockMode };
