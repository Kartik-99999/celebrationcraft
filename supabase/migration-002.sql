-- CelebrationCraft 2.0 — migration 002: Postgres-authoritative payments
-- Run AFTER supabase/schema.sql on existing databases. Fresh installs get
-- these objects from schema.sql directly (kept in sync below).
--
-- Why: the payment gate (orders, idempotency, payment claims, webhook events)
-- must be transactionally reliable. These columns/tables let Postgres enforce
-- uniqueness atomically instead of trusting per-instance memory or files.

-- Full order record (fast store shape) for idempotent replay + history.
alter table orders add column if not exists response jsonb;
alter table orders add column if not exists history jsonb not null default '[]'::jsonb;
alter table orders add column if not exists method text;
alter table orders add column if not exists mode text;

-- Webhook event dedupe: insert-once, 409 means already processed.
create table if not exists webhook_events (
  event_id text primary key,
  received_at timestamptz not null default now()
);
alter table webhook_events enable row level security;
-- No public policies (deny-by-default; server uses service role).
