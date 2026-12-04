-- CelebrationCraft 2.0 — Supabase Postgres schema (migration 001)
-- Apply with: supabase db push  (or paste into the Supabase SQL editor).
-- All access goes through the service-role key on the server (api/_db.js).
-- RLS is enabled with deny-by-default policies so anon key reads nothing.

-- ── Customers ──────────────────────────────────────────────────────────
create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  whatsapp text check (whatsapp is null or whatsapp ~ '^\+?[0-9]{10,15}$'),
  consent_whatsapp boolean not null default false,
  opt_out boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_customers_whatsapp on customers (whatsapp);

-- ── Administrators (server login; password = sha256 hex, see api/_lib.js) ─
create table if not exists admin_users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (char_length(username) between 3 and 64),
  password_hash text not null check (
    password_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[0-9a-f]+\$[0-9a-f]+$'
    or password_hash ~ '^[0-9a-f]{64}$'
  ),
  role text not null default 'admin' check (role in ('admin', 'support')),
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

-- ── Template catalogue (mirrors templates/registry.json) ───────────────
create table if not exists templates (
  file text primary key,
  title text not null,
  occasion text not null,
  price_inr integer not null default 100 check (price_inr >= 0),
  schema_version integer not null default 2,
  active boolean not null default true
);

-- ── Coupons (server is the pricing authority) ──────────────────────────
create table if not exists coupons (
  code text primary key,
  kind text not null check (kind in ('percent', 'flat')),
  value integer not null check (value > 0),
  max_discount_inr integer check (max_discount_inr is null or max_discount_inr > 0),
  active boolean not null default true,
  usage_limit integer check (usage_limit is null or usage_limit > 0),
  used_count integer not null default 0 check (used_count >= 0),
  expires_at timestamptz
);

-- ── Orders (server-minted; browser never decides paid state) ───────────
create table if not exists orders (
  id text primary key,
  customer_id uuid references customers (id) on delete set null,
  template_file text not null references templates (file),
  coupon_code text references coupons (code),
  base_amount_inr integer not null check (base_amount_inr >= 0),
  discount_inr integer not null default 0 check (discount_inr >= 0),
  final_amount_inr integer not null check (final_amount_inr >= 0),
  currency text not null default 'INR' check (currency = 'INR'),
  status text not null default 'created'
    check (status in ('created', 'paid', 'failed', 'cancelled', 'refunded', 'expired')),
  rzp_order_id text unique,
  idempotency_key text unique,
  customer_name text,
  occasion text,
  photo_count integer not null default 0 check (photo_count >= 0),
  -- Payment-gate fields (authoritative store; see migration-002.sql).
  response jsonb,
  history jsonb not null default '[]'::jsonb,
  method text,
  mode text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists webhook_events (
  event_id text primary key,
  received_at timestamptz not null default now()
);
create index if not exists idx_orders_status on orders (status);
create index if not exists idx_orders_template on orders (template_file);
create index if not exists idx_orders_created on orders (created_at desc);

-- ── Payments (UNIQUE razorpay payment id => duplicate prevention) ──────
create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references orders (id) on delete cascade,
  rzp_payment_id text not null unique,
  rzp_order_id text,
  amount_inr integer not null check (amount_inr >= 0),
  currency text not null default 'INR',
  status text not null default 'captured'
    check (status in ('created', 'authorized', 'captured', 'failed', 'refunded')),
  method text,
  raw jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_payments_order on payments (order_id);

-- ── Refunds ────────────────────────────────────────────────────────────
create table if not exists refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments (id) on delete cascade,
  rzp_refund_id text unique,
  amount_inr integer not null check (amount_inr > 0),
  status text not null default 'pending'
    check (status in ('pending', 'processed', 'failed')),
  created_at timestamptz not null default now()
);

-- ── Uploaded photographs (bytes in Supabase Storage: photos bucket) ────
create table if not exists photos (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references orders (id) on delete cascade,
  storage_path text not null,
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5242880),
  width integer check (width is null or width > 0),
  height integer check (height is null or height > 0),
  created_at timestamptz not null default now()
);
create index if not exists idx_photos_order on photos (order_id);

-- ── Generated / published websites ─────────────────────────────────────
create table if not exists sites (
  id text primary key,
  order_id text not null references orders (id) on delete cascade,
  template_file text not null,
  title text not null default 'Celebration',
  status text not null default 'published'
    check (status in ('published', 'unpublished', 'deleted', 'expired')),
  expires_at timestamptz,
  view_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_sites_order on sites (order_id);
create index if not exists idx_sites_status on sites (status);

-- ── WhatsApp delivery queue ────────────────────────────────────────────
create table if not exists deliveries (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references orders (id) on delete cascade,
  site_id text references sites (id) on delete set null,
  recipient text not null check (recipient ~ '^\+?[0-9]{10,15}$'),
  provider text not null default 'mock' check (provider in ('twilio', 'meta', 'mock')),
  status text not null default 'queued'
    check (status in ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped_opt_out')),
  attempts integer not null default 0 check (attempts >= 0),
  next_retry_at timestamptz,
  last_error text,
  provider_msg_id text,
  dedupe_key text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_deliveries_status_retry
  on deliveries (status, next_retry_at) where status in ('queued', 'sending', 'failed');

-- ── Admin audit log (append-only) ──────────────────────────────────────
create table if not exists audit_logs (
  id bigserial primary key,
  actor text not null,
  action text not null,
  entity text,
  entity_id text,
  meta jsonb,
  ip text,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_created on audit_logs (created_at desc);
create index if not exists idx_audit_entity on audit_logs (entity, entity_id);

-- ── Application settings (key/value) ───────────────────────────────────
create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- ── updated_at trigger ─────────────────────────────────────────────────
create or replace function cc_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;
drop trigger if exists trg_orders_touch on orders;
create trigger trg_orders_touch before update on orders
  for each row execute function cc_touch_updated_at();
drop trigger if exists trg_sites_touch on sites;
create trigger trg_sites_touch before update on sites
  for each row execute function cc_touch_updated_at();
drop trigger if exists trg_deliveries_touch on deliveries;
create trigger trg_deliveries_touch before update on deliveries
  for each row execute function cc_touch_updated_at();
drop trigger if exists trg_app_settings_touch on app_settings;
create trigger trg_app_settings_touch before update on app_settings
  for each row execute function cc_touch_updated_at();

-- ── Atomic coupon claiming (fresh installs; existing DBs use migration-004) ──
create or replace function claim_coupon(p_code text)
returns table (code text, kind text, value integer, max_discount_inr integer)
language plpgsql security definer as $$
declare
  r record;
begin
  update coupons
     set used_count = used_count + 1
   where coupons.code = upper(trim(p_code))
     and coupons.active = true
     and (coupons.expires_at is null or coupons.expires_at > now())
     and (coupons.usage_limit is null or coupons.used_count < coupons.usage_limit)
  returning coupons.code, coupons.kind, coupons.value, coupons.max_discount_inr
  into r;
  if not found then
    raise exception 'coupon unavailable' using errcode = 'P0001';
  end if;
  code := r.code; kind := r.kind; value := r.value; max_discount_inr := r.max_discount_inr;
  return next;
end $$;

-- ── Row Level Security: deny-by-default (server uses service role) ─────
alter table customers enable row level security;
alter table admin_users enable row level security;
alter table templates enable row level security;
alter table coupons enable row level security;
alter table orders enable row level security;
alter table payments enable row level security;
alter table refunds enable row level security;
alter table photos enable row level security;
alter table sites enable row level security;
alter table deliveries enable row level security;
alter table audit_logs enable row level security;
alter table app_settings enable row level security;
alter table webhook_events enable row level security;
-- No public policies: anon/authenticated keys can read nothing.
-- All queries run server-side with SUPABASE_SERVICE_KEY (api/_db.js).

-- ── Storage bucket for photos + published sites (run once) ─────────────
-- insert into storage.buckets (id, name, public) values ('photos', 'photos', false)
--   on conflict (id) do nothing;
-- insert into storage.buckets (id, name, public) values ('sites', 'sites', true)
--   on conflict (id) do nothing;
