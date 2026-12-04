// api/admin-data.js — database-backed admin dashboard API (admin only).
// Sections: summary | orders | deliveries | sites | audit | health.
// Every number comes from persisted rows; when the DB is not configured the
// endpoint answers 501 and the dashboard labels itself "Demo data".
'use strict';

const lib = require('./_lib');
const db = require('./_db');

function toUiOrder(r) {
  return {
    id: r.id,
    name: r.customer_name || 'Customer',
    template: r.template_file || r.template || '—',
    templateName: r.template_file || r.template || '—',
    occasion: r.occasion || '—',
    amount: Number(r.final_amount_inr ?? r.amount_rs ?? 0) || 0,
    status: r.status === 'paid' ? 'paid' : (r.status || 'pending'),
    whatsapp: r.whatsapp || '',
    photoCount: Number(r.photo_count) || 0,
    date: r.created_at || '',
  };
}

async function summary() {
  const { rows } = await db.select('orders', { selectCols: 'id,status,final_amount_inr,template_file,created_at', order: 'created_at.desc', limit: 1000 });
  const today = new Date().toISOString().slice(0, 10);
  const byStatus = {};
  let revenue = 0, todayRevenue = 0, todayOrders = 0;
  const tmpl = {};
  const series = {};
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    series[d.toISOString().slice(0, 10)] = 0;
  }
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    if (r.status === 'paid') {
      const amt = Number(r.final_amount_inr) || 0;
      revenue += amt;
      const day = String(r.created_at || '').slice(0, 10);
      if (day in series) series[day] += amt;
      if (day === today) { todayRevenue += amt; todayOrders += 1; }
    }
    if (r.status === 'paid' || r.status === 'created') {
      tmpl[r.template_file || 'unknown'] = (tmpl[r.template_file || 'unknown'] || 0) + 1;
    }
  }
  const { rows: delivs } = await db.select('deliveries', { selectCols: 'status', limit: 1000 });
  const delByStatus = {};
  for (const d of delivs) delByStatus[d.status] = (delByStatus[d.status] || 0) + 1;
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const series7 = Object.entries(series).map(([day, rev]) => ({ day: dayNames[new Date(day + 'T00:00:00Z').getUTCDay()], rev }));
  const colors = ['#8B5CF6', '#00D4AA', '#E63946', '#A78BFA', '#4361EE', '#D97706', '#F43F5E', '#00FF88'];
  const templates = Object.entries(tmpl).sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([name, orders], i) => ({ name, orders, color: colors[i % colors.length] }));
  return {
    totalOrders: rows.length, revenue, todayRevenue, todayOrders, byStatus,
    deliveries: delByStatus, series7, templates,
  };
}

async function list(table, q, map) {
  const page = Math.max(1, Number(q.page) || 1);
  const per = Math.min(100, Math.max(1, Number(q.per) || 20));
  const filters = [];
  if (q.status && /^[a-z_]+$/.test(q.status)) filters.push(`status=eq.${q.status}`);
  if (q.q && q.q.length <= 64) {
    const needle = `%${encodeURIComponent(q.q)}%`;
    if (table === 'orders') filters.push(`or=(id.ilike.${needle},customer_name.ilike.${needle})`);
    else if (table === 'deliveries') filters.push(`or=(order_id.ilike.${needle},recipient.ilike.${needle})`);
    else if (table === 'sites') filters.push(`or=(id.ilike.${needle},order_id.ilike.${needle})`);
    else if (table === 'audit_logs') filters.push(`or=(action.ilike.${needle},entity.ilike.${needle},actor.ilike.${needle})`);
  }
  const { rows, total } = await db.select(table, {
    filters, order: table === 'audit_logs' ? 'id.desc' : 'created_at.desc',
    limit: per, offset: (page - 1) * per, count: true,
  });
  return { rows: map ? rows.map(map) : rows, total, page, per };
}

function health() {
  return {
    ok: true,
    db: db.dbEnabled(),
    upstash: Boolean(process.env.UPSTASH_REDIS_REST_URL),
    razorpay: lib.activeKeyMode(),
    whatsapp: process.env.TWILIO_ACCOUNT_SID ? 'twilio' : process.env.META_WA_TOKEN ? 'meta' : process.env.WHATSAPP_MOCK === 'true' ? 'mock' : 'none',
    time: new Date().toISOString(),
  };
}

module.exports = async function handler(req, res) {
  lib.setCors(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return lib.fail(res, 405, 'Method not allowed.');
  if (!lib.requireAdmin(req, res)) return;
  if (!await lib.enforceRateLimit(req, res, 'admin-data', 120, 60 * 1000)) return;
  if (!db.dbEnabled()) return lib.fail(res, 501, 'Database is not configured.');
  try {
    const q = req.query || {};
    const section = q.section || 'summary';
    let data;
    if (section === 'summary') data = await summary();
    else if (section === 'orders') data = await list('orders', q, toUiOrder);
    else if (section === 'deliveries') data = await list('deliveries', q);
    else if (section === 'sites') data = await list('sites', q);
    else if (section === 'audit') data = await list('audit_logs', q);
    else if (section === 'health') data = health();
    else return lib.fail(res, 400, 'Unknown section.');
    await db.audit('admin', 'admin.view', section, null, null, lib.clientIp(req));
    return res.status(200).json({ ok: true, section, data });
  } catch (err) {
    return lib.serverError(res, err, 'Dashboard data failed to load.');
  }
};
