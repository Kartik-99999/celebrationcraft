// api/admin-verify.js — checks an admin session token. Used by admin.html on load.
'use strict';

const lib = require('./_lib');

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return lib.fail(res, 405, 'Method not allowed.');
  }
  if (!await lib.enforceRateLimit(req, res, 'admin-verify', 60, 60 * 1000)) return;
  if (!lib.requireAdmin(req, res)) return;
  return res.status(200).json({ ok: true });
};
