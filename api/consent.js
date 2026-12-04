// api/consent.js — WhatsApp opt-out / opt-in (per phone number).
// Opting OUT is always one call (your right to silence). Opting back in is
// also open but rate-limited; it only re-enables future queue requests —
// queueing itself still requires a paid order + per-request consent.
'use strict';

const lib = require('./_lib');
const db = require('./_db');
const wa = require('./_wa');

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');
  if (!await lib.enforceRateLimit(req, res, 'consent', 10, 60 * 1000)) return;
  if (!db.dbEnabled()) return lib.fail(res, 501, 'Consent store is not configured.');

  try {
    const body = req.body || {};
    const to = wa.normalizeRecipient(body.phone || body.recipient);
    if (!to) return lib.fail(res, 400, 'Enter a valid phone number (10–15 digits).');
    if (typeof body.opt_out !== 'boolean') {
      return lib.fail(res, 400, 'Missing opt_out flag.');
    }
    const { rows } = await db.select('customers', {
      filters: [`whatsapp=eq.${encodeURIComponent(to)}`],
      selectCols: 'id,opt_out', limit: 1,
    });
    if (rows.length === 0) {
      await db.insert('customers', {
        name: 'WhatsApp contact', whatsapp: to,
        consent_whatsapp: !body.opt_out, opt_out: body.opt_out,
      });
    } else {
      await db.updateEq('customers', {
        opt_out: body.opt_out,
        ...(body.opt_out ? {} : { consent_whatsapp: true }),
      }, 'id', rows[0].id);
    }
    await db.audit('customer', body.opt_out ? 'consent.opt_out' : 'consent.opt_in',
      'customers', to.slice(0, 6) + '****', null, lib.clientIp(req));
    return res.status(200).json({ ok: true, opt_out: body.opt_out });
  } catch (err) {
    return lib.serverError(res, err, 'Could not save preference. Please try again.');
  }
};
