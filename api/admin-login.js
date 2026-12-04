// api/admin-login.js — env-based admin auth. Issues short-lived HMAC session tokens.
// Env required: ADMIN_USERNAME, ADMIN_PASSWORD_HASH (sha256 hex), ADMIN_SESSION_SECRET (>=32 chars).
'use strict';

const lib = require('./_lib');

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return lib.fail(res, 405, 'Method not allowed.');

  // Strict rate limit on login: 5 attempts / IP / minute
  if (!await lib.enforceRateLimit(req, res, 'admin-login', 5, 60 * 1000)) return;

  try {
    if (!lib.adminConfigured()) {
      return lib.fail(res, 503, 'Admin access is not configured.');
    }
    const { username, password } = req.body || {};
    if (!lib.isStr(username, 64) || !lib.isStr(password, 256)) {
      // Generic message — do not reveal which field was wrong
      return lib.fail(res, 401, 'Invalid credentials.');
    }
    if (!lib.verifyAdminCredentials(username, password)) {
      return lib.fail(res, 401, 'Invalid credentials.');
    }
    const token = lib.mintAdminToken();
    return res.status(200).json({ ok: true, token, expires_in: lib.ADMIN_SESSION_TTL_MS / 1000 });
  } catch (err) {
    return lib.serverError(res, err, 'Login failed. Please try again.');
  }
};
