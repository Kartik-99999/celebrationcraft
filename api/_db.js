// api/_db.js — Supabase Postgres + Storage via REST (zero deps, Node 18+).
// Primary durable store when SUPABASE_URL + SUPABASE_SERVICE_KEY are set.
// The service key NEVER leaves the server: this module runs only in /api/*.
//
// Order/payment writes are dual-written: the fast store (api/_orders.js —
// Upstash/file) stays authoritative for payment gating, and every write is
// mirrored here best-effort for cross-device durability + admin analytics.
// New tables (photos, sites, deliveries, audit) live ONLY here and return an
// honest 501 from their endpoints when the DB is not configured.
'use strict';

function dbEnabled() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);
}

function baseUrl() {
  return String(process.env.SUPABASE_URL).replace(/\/+$/, '');
}

async function reqJson(method, path, { query = '', body, extraHeaders = {} } = {}) {
  const url = `${baseUrl()}${path}${query}`;
  const resp = await fetch(url, {
    method,
    headers: {
      apikey: process.env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await resp.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { /* non-JSON error */ }
  if (!resp.ok) {
    const err = new Error(`supabase ${method} ${path} -> ${resp.status}`);
    err.status = resp.status;
    err.body = text.slice(0, 500);
    throw err;
  }
  // PostgREST count comes back in Content-Range: "*/42" or "0-9/42"
  let total = null;
  const cr = resp.headers && resp.headers.get ? resp.headers.get('content-range') : null;
  if (cr && cr.includes('/')) {
    const n = Number(cr.split('/')[1]);
    if (Number.isFinite(n)) total = n;
  }
  return { data: json, total };
}

function esc(v) {
  return encodeURIComponent(String(v));
}

// ── Generic table ops ────────────────────────────────────────────────
async function insert(table, row) {
  const { data } = await reqJson('POST', `/rest/v1/${table}`, {
    body: row, extraHeaders: { Prefer: 'return=representation' },
  });
  return Array.isArray(data) ? data[0] : data;
}

async function upsert(table, row, onConflict) {
  const { data } = await reqJson('POST', `/rest/v1/${table}`, {
    body: row,
    extraHeaders: { Prefer: 'resolution=merge-duplicates,return=representation' },
    query: onConflict ? `?on_conflict=${esc(onConflict)}` : '',
  });
  return Array.isArray(data) ? data[0] : data;
}

// filters: ["status=eq.paid", "created_at=gte.2026-01-01"], select: "id,status"
async function select(table, { filters = [], selectCols = '*', order = '', limit = 50, offset = 0, count = false } = {}) {
  const q = [`select=${esc(selectCols)}`, ...filters];
  if (order) q.push(`order=${esc(order)}`);
  if (limit) q.push(`limit=${limit}`);
  if (offset) q.push(`offset=${offset}`);
  const headers = count ? { Prefer: 'count=exact' } : {};
  const { data, total } = await reqJson('GET', `/rest/v1/${table}`, {
    query: `?${q.join('&')}`, extraHeaders: headers,
  });
  return { rows: Array.isArray(data) ? data : [], total };
}

async function updateEq(table, patch, col, val) {
  const { data } = await reqJson('PATCH', `/rest/v1/${table}`, {
    query: `?${esc(col)}=eq.${esc(val)}`,
    body: patch, extraHeaders: { Prefer: 'return=representation' },
  });
  return Array.isArray(data) ? data[0] || null : data;
}

// ── Order/payment mirror (called by api/_orders.js, must never throw) ──
function orderRowFrom(rec) {
  const base = Number.isFinite(+rec.base_amount) ? +rec.base_amount
    : (Number(rec.amount_rs) || 0) + (Number(rec.discount) || 0);
  return {
    id: rec.id,
    template_file: rec.template && rec.template !== 'custom' ? rec.template : 't1-luxury-birthday.html',
    coupon_code: rec.coupon || null,
    base_amount_inr: base,
    discount_inr: Number(rec.discount) || 0,
    final_amount_inr: Number(rec.amount_rs) || 0,
    currency: 'INR',
    status: ['created', 'paid', 'failed', 'cancelled', 'refunded', 'expired'].includes(rec.status) ? rec.status : 'created',
    rzp_order_id: rec.rzp_order_id || null,
    idempotency_key: rec.idempotency_key || null,
    customer_name: rec.customer_name || null,
    occasion: rec.occasion || null,
    photo_count: Number(rec.photo_count) || 0,
  };
}

// Custom builds have no template file; keep FK valid via a synthetic row.
async function ensureCustomTemplateRow() {
  try {
    await insert('templates', {
      file: 'custom-build.html', title: 'Custom Design', occasion: 'custom',
      price_inr: 500, schema_version: 2, active: true,
    });
  } catch (_) { /* already exists -> unique violation, ignore */ }
}

async function mirrorOrder(rec) {
  if (!dbEnabled() || !rec || !rec.id) return;
  try {
    if (!rec.template || rec.template === 'custom') await ensureCustomTemplateRow();
    const row = orderRowFrom(rec);
    if (!rec.template || rec.template === 'custom') row.template_file = 'custom-build.html';
    await upsert('orders', row, 'id');
    if (rec.payment_id) {
      await upsert('payments', {
        order_id: rec.id,
        rzp_payment_id: rec.payment_id,
        rzp_order_id: rec.rzp_order_id || null,
        amount_inr: Number(rec.amount_rs) || 0,
        currency: 'INR',
        status: rec.status === 'paid' ? 'captured' : rec.status === 'refunded' ? 'refunded' : 'created',
        method: rec.method || null,
      }, 'rzp_payment_id');
    }
  } catch (err) {
    console.error('[db] mirror failed (non-fatal):', err && err.message ? err.message : err);
  }
}

// ── Audit log ────────────────────────────────────────────────────────
async function audit(actor, action, entity, entityId, meta, ip) {
  if (!dbEnabled()) return;
  try {
    await insert('audit_logs', {
      actor: String(actor || 'system').slice(0, 64),
      action: String(action || '').slice(0, 64),
      entity: entity ? String(entity).slice(0, 64) : null,
      entity_id: entityId ? String(entityId).slice(0, 128) : null,
      meta: meta || null,
      ip: ip ? String(ip).slice(0, 64) : null,
    });
  } catch (err) {
    console.error('[db] audit failed (non-fatal):', err && err.message ? err.message : err);
  }
}

// ── Storage (photos bucket private, sites bucket public) ─────────────
async function storageUpload(bucket, objectPath, bytesBuffer, contentType) {
  const url = `${baseUrl()}/storage/v1/object/${esc(bucket)}/${objectPath.split('/').map(esc).join('/')}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: process.env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
      'Content-Type': contentType,
      'x-upsert': 'true',
    },
    body: bytesBuffer,
  });
  if (!resp.ok) {
    const err = new Error(`storage upload -> ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return true;
}

function storagePublicUrl(bucket, objectPath) {
  return `${baseUrl()}/storage/v1/object/public/${esc(bucket)}/${objectPath.split('/').map(esc).join('/')}`;
}

// Signed URL for PRIVATE buckets (photos stay access-controlled).
async function storageSign(bucket, objectPath, expiresInSec = 3600) {
  const url = `${baseUrl()}/storage/v1/object/sign/${esc(bucket)}/${objectPath.split('/').map(esc).join('/')}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: process.env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ expiresIn: expiresInSec }),
  });
  if (!resp.ok) {
    const err = new Error(`storage sign -> ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  const json = JSON.parse(await resp.text());
  if (!json || typeof json.signedURL !== 'string') throw new Error('storage sign: bad response');
  return `${baseUrl()}${json.signedURL}`;
}

module.exports = {
  dbEnabled, baseUrl,
  reqJson, insert, upsert, select, updateEq,
  mirrorOrder, audit,
  storageUpload, storagePublicUrl, storageSign,
};
