// Vercel entrypoint for grouped JSON APIs. The gateway does not change
// methods, headers, response objects, parsed request bodies or auth checks.
// Site, photo, and the raw-body Razorpay webhook retain their own entrypoints.
'use strict';

const handlers = Object.freeze(Object.assign(Object.create(null), {
  'admin-data': require('./admin-data.js'),
  'admin-login': require('./admin-login.js'),
  'admin-verify': require('./admin-verify.js'),
  'claim-free-order': require('./claim-free-order.js'),
  'consent': require('./consent.js'),
  'create-order': require('./create-order.js'),
  'delete-site': require('./delete-site.js'),
  'delivery-queue': require('./delivery-queue.js'),
  'delivery-run': require('./delivery-run.js'),
  'delivery-status': require('./delivery-status.js'),
  'order-status': require('./order-status.js'),
  'payment-event': require('./payment-event.js'),
  'publish-site': require('./publish-site.js'),
  'send-whatsapp': require('./send-whatsapp.js'),
  'unpublish-site': require('./unpublish-site.js'),
  'upload-photo': require('./upload-photo.js'),
  'verify-payment': require('./verify-payment.js'),
}));

const MARKER = '__cc_dispatch';
const INTERNAL_PATHS = new Set(['/api/_gateway', '/api/_gateway.js']);

module.exports = async function gateway(req, res) {
  let parsed;
  try {
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
      return res.status(404).json({ error: 'Not found.' });
    }
    parsed = new URL(req.url, 'http://celebrationcraft.invalid');
  } catch {
    return res.status(404).json({ error: 'Not found.' });
  }

  // Vercel can expose the public URL or the rewritten function URL to Node.
  // The public pathname is authoritative whenever it is present.
  const pathName = /^\/api\/([a-z-]+)(?:\.js)?$/.exec(parsed.pathname)?.[1];
  const pathnameHandler = pathName && Object.hasOwn(handlers, pathName) ? pathName : null;
  const originalQuery = req.query || Object.create(null);
  const markerInQuery = Object.hasOwn(originalQuery, MARKER) ? originalQuery[MARKER] : undefined;
  const markerInUrl = parsed.searchParams.getAll(MARKER);
  if (Array.isArray(markerInQuery) || markerInUrl.length > 1 ||
      (markerInQuery !== undefined && markerInUrl.length && markerInQuery !== markerInUrl[0])) {
    return res.status(404).json({ error: 'Not found.' });
  }
  const marker = markerInQuery ?? markerInUrl[0];
  const endpoint = pathnameHandler || (INTERNAL_PATHS.has(parsed.pathname) ? marker : null);
  if (typeof endpoint !== 'string' || !Object.hasOwn(handlers, endpoint) ||
      (pathnameHandler && marker !== undefined && marker !== pathnameHandler)) {
    return res.status(404).json({ error: 'Not found.' });
  }

  if (Object.hasOwn(originalQuery, MARKER)) {
    const { [MARKER]: _, ...query } = originalQuery;
    req.query = query;
  }
  if (markerInUrl.length) {
    parsed.searchParams.delete(MARKER);
    req.url = parsed.pathname + parsed.search;
  }
  return handlers[endpoint](req, res);
};
