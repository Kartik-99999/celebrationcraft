// api/delivery-run.js — delivery worker (Vercel Cron / admin triggered).
// Picks due queued rows, sends via the shared provider sender, records the
// provider response, and retries with exponential backoff (max 5 attempts).
// Auth: admin session token OR CRON_SECRET bearer. Never marks 'delivered'
// unless a provider says so; mock sends are labelled provider=mock and must
// be displayed as test-mode by every UI (see delivery-status + admin panel).
'use strict';

const lib = require('./_lib');
const db = require('./_db');
const sites = require('./_sites');
const store = require('./_orders');
const wa = require('./_wa');

const MAX_ATTEMPTS = 5;
const BATCH = 10;

function authorized(req) {
  const tok = lib.bearerToken(req);
  if (!tok) return false;
  if (lib.adminConfigured() && lib.verifyAdminToken(tok)) return true;
  const cron = process.env.CRON_SECRET;
  if (cron && cron.length >= 16 && lib.timingSafeEq(tok, cron)) return true;
  return false;
}

function backoffMs(attempts) {
  return Math.min(2 ** attempts * 60 * 1000, 4 * 60 * 60 * 1000);
}

async function optedOut(recipient) {
  const { rows } = await db.select('customers', {
    filters: [`whatsapp=eq.${encodeURIComponent(recipient)}`],
    selectCols: 'opt_out', limit: 1,
  });
  return rows.length > 0 && rows[0].opt_out === true;
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST' && req.method !== 'GET') return lib.fail(res, 405, 'Method not allowed.');
  if (!(await lib.enforceRateLimit(req, res, 'delivery-run', 60, 60 * 1000))) return;
  if (!authorized(req)) return lib.fail(res, 401, 'Unauthorized.');
  if (!db.dbEnabled()) return lib.fail(res, 501, 'Delivery store is not configured.');

  const summary = { checked: 0, sent: 0, failed: 0, skipped: 0 };
  try {
    const now = new Date().toISOString();
    const { rows } = await db.select('deliveries', {
      filters: [
        'status=in.(queued,sending)',
        `or=(next_retry_at.is.null,next_retry_at.lte.${encodeURIComponent(now)})`,
      ],
      order: 'created_at.asc', limit: BATCH,
    });
    // PostgREST 'failed + attempts<max' retry set (failed is otherwise terminal).
    const { rows: retries } = await db.select('deliveries', {
      filters: [
        'status=eq.failed',
        `attempts=lt.${MAX_ATTEMPTS}`,
        `next_retry_at=lte.${encodeURIComponent(now)}`,
      ],
      order: 'created_at.asc', limit: BATCH,
    });
    const due = [...rows, ...retries].slice(0, BATCH);

    for (const d of due) {
      summary.checked += 1;
      try {
        if (await optedOut(d.recipient)) {
          await db.updateEq('deliveries', { status: 'skipped_opt_out', last_error: 'recipient opted out' }, 'id', d.id);
          summary.skipped += 1;
          continue;
        }
        await db.updateEq('deliveries', { status: 'sending' }, 'id', d.id);
        const order = await store.findById(d.order_id);
        const base = sites.publicBaseUrl(req);
        const siteUrl = d.site_id ? `${base}/site/${d.site_id}` : `${base}/generator`;
        const message = wa.buildMessage({
          customerName: order ? order.customer_name : 'there',
          templateName: order ? order.template : 'your celebration site',
          orderId: d.order_id, siteUrl,
        });
        const result = await wa.sendViaProviders(wa.digits(d.recipient), message);
        if (result.ok) {
          await db.updateEq('deliveries', {
            status: 'sent', provider: result.provider,
            provider_msg_id: result.providerMsgId || null, last_error: null,
          }, 'id', d.id);
          summary.sent += 1;
        } else if (result.fallbackUrl) {
          // No provider configured: leave queued for a configured run, but
          // record why so the admin panel can show the manual fallback link.
          await db.updateEq('deliveries', {
            status: 'queued', last_error: 'no provider configured',
            next_retry_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          }, 'id', d.id);
          summary.failed += 1;
        } else {
          const attempts = (Number(d.attempts) || 0) + 1;
          const terminal = attempts >= MAX_ATTEMPTS;
          await db.updateEq('deliveries', {
            status: 'failed', provider: result.provider, attempts,
            last_error: (result.error || 'send failed').slice(0, 500),
            next_retry_at: terminal ? null : new Date(Date.now() + backoffMs(attempts)).toISOString(),
          }, 'id', d.id);
          summary.failed += 1;
        }
      } catch (err) {
        try {
          await db.updateEq('deliveries', {
            status: 'failed', last_error: `worker: ${(err && err.message) || 'error'}`.slice(0, 500),
            next_retry_at: new Date(Date.now() + backoffMs((Number(d.attempts) || 0) + 1)).toISOString(),
          }, 'id', d.id);
        } catch (_) { /* row may be gone; continue batch */ }
        summary.failed += 1;
      }
    }
    await db.audit('worker', 'delivery.run', 'deliveries', null, summary, lib.clientIp(req));
    return res.status(200).json({ ok: true, ...summary });
  } catch (err) {
    return lib.serverError(res, err, 'Delivery run failed. Please try again.');
  }
};
