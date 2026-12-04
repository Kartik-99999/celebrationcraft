// api/site.js — public site gateway: GET /site/:id (or /api/site?id=).
// Checks publish state + expiry, then redirects to the rendered HTML on the
// storage origin (separate-origin isolation for generated content).
// Unpublished / expired / deleted / missing sites get an honest page,
// never a redirect to someone else's content.
'use strict';

const lib = require('./_lib');
const db = require('./_db');

function gonePage(reason) {
  const msg = lib.escHtml(reason);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CelebrationCraft</title></head><body style="font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#0b1020;color:#fff;margin:0"><main style="text-align:center;padding:2rem"><h1 style="font-size:1.4rem">This celebration page is unavailable</h1><p style="opacity:.75">${msg}</p><p><a style="color:#8ab4ff" href="/">Create your own at CelebrationCraft</a></p></main></body></html>`;
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return lib.fail(res, 405, 'Method not allowed.');
  // Public route, generous limit to survive share spikes.
  if (!await lib.enforceRateLimit(req, res, 'site-view', 300, 60 * 1000)) return;

  try {
    const q = req.query || {};
    const id = q.id || (req.url && req.url.split('/site/')[1] && req.url.split('/site/')[1].split('?')[0]);
    if (typeof id !== 'string' || !/^s_[A-Za-z0-9_-]{8,64}$/.test(id)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).send(gonePage('The link looks incomplete. Please check the URL.'));
    }
    if (!db.dbEnabled()) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(503).send(gonePage('Publishing is not configured on this deployment.'));
    }
    const { rows } = await db.select('sites', {
      filters: [`id=eq.${encodeURIComponent(id)}`],
      selectCols: 'id,status,expires_at,view_count', limit: 1,
    });
    const site = rows[0];
    const unavailable = async (reason, status) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(status).send(gonePage(reason));
    };
    if (!site || site.status === 'deleted') return unavailable('This page was removed by its owner.', 404);
    if (site.status === 'expired') return unavailable('This celebration page has expired.', 410);
    if (site.status !== 'published') return unavailable('This page has been unpublished by its owner.', 404);
    if (site.expires_at && new Date(site.expires_at).getTime() < Date.now()) {
      // Self-cleaning expiry: revoke bytes on first expired hit (best-effort;
      // the 410 is served regardless), then mark expired so it stays dead.
      try {
        await db.storageRemove('sites', `${id}/index.html`);
        await db.updateEq('sites', { status: 'expired' }, 'id', id);
      } catch (_) { /* storage hiccup: 410 still served, next hit retries */ }
      return unavailable('This celebration page has expired.', 410);
    }
    // Best-effort view counter (failures never block the redirect).
    try {
      await db.updateEq('sites', { view_count: (Number(site.view_count) || 0) + 1 }, 'id', id);
    } catch (_) { /* ignore */ }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Location', db.storagePublicUrl('sites', `${id}/index.html`));
    return res.status(302).end();
  } catch (err) {
    return lib.serverError(res, err, 'Could not load this page. Please try again.');
  }
};
