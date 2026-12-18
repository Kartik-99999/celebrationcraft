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

// ── Postgres-authoritative payment store ─────────────────────────────
// Same record shape as api/_orders.js file backend, but every uniqueness
// guarantee (order id, idempotency key, payment id, webhook event) is
// enforced by a Postgres constraint — atomic across serverless instances.
function rowToRecord(row, paymentId) {
  if (!row) return null;
  const finalRs = Number(row.final_amount_inr) || 0;
  return {
    id: row.id,
    rzp_order_id: row.rzp_order_id || '',
    payment_id: paymentId !== undefined ? paymentId : '',
    status: row.status || 'created',
    method: row.method || '',
    amount_rs: finalRs,
    amount_paise: finalRs * 100,
    base_amount: Number(row.base_amount_inr) || 0,
    discount: Number(row.discount_inr) || 0,
    currency: 'INR',
    template: row.template_file || '',
    coupon: row.coupon_code || '',
    customer_name: row.customer_name || '',
    occasion: row.occasion || '',
    mode: row.mode || '',
    photo_count: Number(row.photo_count) || 0,
    idempotency_key: row.idempotency_key || '',
    response: row.response || null,
    history: Array.isArray(row.history) ? row.history : [],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function pgFindById(id) {
  if (!id) return null;
  const { rows } = await select('orders', {
    filters: [`id=eq.${esc(id)}`], limit: 1,
  });
  if (!rows[0]) return null;
  const pay = await select('payments', {
    filters: [`order_id=eq.${esc(id)}`], selectCols: 'rzp_payment_id', order: 'created_at.desc', limit: 1,
  });
  return rowToRecord(rows[0], pay.rows[0] ? pay.rows[0].rzp_payment_id : '');
}

async function pgFindByRzpOrderId(rzpId) {
  if (!rzpId) return null;
  const { rows } = await select('orders', {
    filters: [`rzp_order_id=eq.${esc(rzpId)}`], limit: 1,
  });
  return rows[0] ? pgFindById(rows[0].id) : null;
}

async function pgFindByPaymentId(payId) {
  if (!payId) return null;
  const { rows } = await select('payments', {
    filters: [`rzp_payment_id=eq.${esc(payId)}`], selectCols: 'order_id,rzp_payment_id', limit: 1,
  });
  if (!rows[0]) return null;
  const rec = await pgFindById(rows[0].order_id);
  if (rec) rec.payment_id = rows[0].rzp_payment_id;
  return rec;
}

async function pgFindByIdempotencyKey(k) {
  if (!k) return null;
  const { rows } = await select('orders', {
    filters: [`idempotency_key=eq.${esc(k)}`], limit: 1,
  });
  return rows[0] ? pgFindById(rows[0].id) : null;
}

function conflictError(existing) {
  const err = new Error('order conflict');
  err.code = 'ORDER_CONFLICT';
  err.conflictRecord = existing || null;
  return err;
}

async function pgCreate(rec) {
  if (!rec || !rec.id) throw new Error('order id required');
  const row = {
    ...orderRowFrom(rec),
    response: rec.response || null,
    history: [{ t: new Date().toISOString(), ev: 'created', status: rec.status || 'created' }],
    method: rec.method || null,
    mode: rec.mode || null,
  };
  try {
    await insert('orders', row);
  } catch (err) {
    if (err && err.status === 409) {
      // Lost a concurrent-insert race: return the winner for idempotent replay.
      const existing = rec.idempotency_key
        ? await pgFindByIdempotencyKey(rec.idempotency_key)
        : await pgFindById(rec.id);
      throw conflictError(existing);
    }
    throw err;
  }
  if (rec.payment_id) {
    await upsert('payments', {
      order_id: rec.id,
      rzp_payment_id: rec.payment_id,
      rzp_order_id: rec.rzp_order_id || null,
      amount_inr: Number(rec.amount_rs) || 0,
      currency: 'INR',
      status: 'created',
      method: rec.method || null,
    }, 'rzp_payment_id');
  }
  return pgFindById(rec.id);
}

const PG_PATCH_MAP = {
  status: 'status', rzp_order_id: 'rzp_order_id', response: 'response',
  method: 'method', mode: 'mode', photo_count: 'photo_count',
  customer_name: 'customer_name', occasion: 'occasion',
};

async function pgUpdate(id, patch, historyEv, allowedStatuses) {
  const current = await pgFindById(id);
  if (!current || (allowedStatuses && !allowedStatuses.includes(current.status))) return null;
  const rowPatch = {};
  for (const [k, col] of Object.entries(PG_PATCH_MAP)) {
    if (patch[k] !== undefined) rowPatch[col] = patch[k];
  }
  if (patch.amount_rs !== undefined) rowPatch.final_amount_inr = Number(patch.amount_rs) || 0;
  const history = [...(current.history || []), {
    t: new Date().toISOString(), ev: historyEv || 'update',
    from: current.status, to: patch.status || current.status,
  }];
  rowPatch.history = history;
  const savePayment = () => upsert('payments', {
    order_id: id,
    rzp_payment_id: patch.payment_id,
    rzp_order_id: current.rzp_order_id || null,
    amount_inr: Number(patch.amount_rs !== undefined ? patch.amount_rs : current.amount_rs) || 0,
    currency: 'INR',
    status: patch.status === 'paid' ? 'captured' : patch.status === 'refunded' ? 'refunded' : 'created',
    method: patch.method || current.method || null,
  }, 'rzp_payment_id');
  // A captured payment must be durable before the checkout reads "paid".
  // Both operations are retryable; CAS prevents restoring a refunded order.
  const capture = allowedStatuses && patch.status === 'paid' && patch.payment_id;
  if (capture) await savePayment();
  if (allowedStatuses) {
    const { data } = await reqJson('PATCH', '/rest/v1/orders', {
      query: `?id=eq.${esc(id)}&status=eq.${esc(current.status)}`,
      body: rowPatch, extraHeaders: { Prefer: 'return=representation' },
    });
    if (!Array.isArray(data) || !data[0]) return null;
  } else {
    await updateEq('orders', rowPatch, 'id', id);
  }
  if (patch.payment_id && !capture) await savePayment();
  return pgFindById(id);
}

// Atomic claim: the UNIQUE constraint decides the winner across instances.
async function pgClaimPaymentId(paymentId, orderId) {
  if (!paymentId || !orderId) return false;
  try {
    await insert('payments', {
      order_id: orderId, rzp_payment_id: paymentId, currency: 'INR', status: 'created',
    });
    return true;
  } catch (err) {
    if (err && err.status === 409) {
      const owner = await pgFindByPaymentId(paymentId);
      return Boolean(owner && owner.id === orderId);
    }
    throw err;
  }
}

async function pgEventSeen(eventId) {
  if (!eventId) return false;
  const { rows } = await select('webhook_events', {
    filters: [`event_id=eq.${esc(eventId)}`], selectCols: 'event_id', limit: 1,
  });
  return rows.length > 0;
}

async function pgMarkEventSeen(eventId) {
  if (!eventId) return;
  try {
    await insert('webhook_events', { event_id: eventId });
  } catch (err) {
    if (!err || err.status !== 409) throw err; // 409 = already seen, fine
  }
}

// Atomic event claim: true ONLY for the first claimant across instances.
async function pgClaimEvent(eventId) {
  if (!eventId) return false;
  try {
    await insert('webhook_events', { event_id: eventId });
    return true;
  } catch (err) {
    if (err && err.status === 409) return false;
    throw err;
  }
}

// Claim a coupon atomically (active + unexpired + under limit, else error).
// Returns { ok:true, coupon:{code,kind,value,max} } or { ok:false, error }.
async function claimCoupon(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return { ok: true, coupon: null };
  try {
    const { data } = await reqJson('POST', '/rest/v1/rpc/claim_coupon', {
      body: { p_code: c },
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.code) return { ok: false, error: 'Invalid coupon code' };
    return {
      ok: true,
      coupon: { code: row.code, kind: row.kind, value: Number(row.value), max: row.max_discount_inr === null ? null : Number(row.max_discount_inr) },
    };
  } catch (err) {
    const body = String((err && err.body) || '');
    if (body.includes('coupon unavailable')) {
      return { ok: false, error: 'This coupon is expired, exhausted, or invalid.' };
    }
    throw err;
  }
}

function discountFromCoupon(coupon, base) {
  if (!coupon) return { code: '', discount: 0 };
  const disc = coupon.kind === 'percent'
    ? Math.min(Math.round((base * coupon.value) / 100), coupon.max === null || coupon.max === undefined ? 9999 : coupon.max)
    : Math.min(coupon.value, base);
  return { code: coupon.code, discount: disc };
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

async function storageRead(bucket, objectPath) {
  const url = `${baseUrl()}/storage/v1/object/authenticated/${esc(bucket)}/${objectPath.split('/').map(esc).join('/')}`;
  const token = process.env.SUPABASE_SERVICE_KEY;
  const resp = await fetch(url, {headers:{apikey:token, Authorization:`Bearer ${token}`}, cache:'no-store'});
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`storage read -> ${resp.status}`);
  return resp.text();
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

// Delete objects from a bucket (access revocation). Missing objects are OK.
async function storageRemove(bucket, objectPaths) {
  const paths = (Array.isArray(objectPaths) ? objectPaths : [objectPaths]).filter(Boolean);
  if (paths.length === 0) return true;
  const url = `${baseUrl()}/storage/v1/object/${esc(bucket)}/${paths.map((p) => p.split('/').map(esc).join('/')).join(',')}`;
  const resp = await fetch(url, {
    method: 'DELETE',
    headers: {
      apikey: process.env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
    },
  });
  if (!resp.ok && resp.status !== 404) {
    const err = new Error(`storage remove -> ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return true;
}

// Hard row delete (personal-data erasure; financial rows are never deleted).
async function delEq(table, col, val) {
  await reqJson('DELETE', `/rest/v1/${table}`, {
    query: `?${esc(col)}=eq.${esc(val)}`,
  });
  return true;
}

module.exports = {
  dbEnabled, baseUrl,
  reqJson, insert, upsert, select, updateEq,
  mirrorOrder, audit,
  storageUpload, storageRead, storagePublicUrl, storageSign, storageRemove, delEq,
  pgFindById, pgFindByRzpOrderId, pgFindByPaymentId, pgFindByIdempotencyKey,
  pgCreate, pgUpdate, pgClaimPaymentId, pgEventSeen, pgMarkEventSeen, pgClaimEvent,
  claimCoupon, discountFromCoupon,
};
