-- CelebrationCraft 2.0 — migration 005: allow scrypt admin password hashes
-- Run AFTER schema.sql on existing databases.
-- Fresh installs get the widened check from schema.sql directly.
alter table admin_users drop constraint if exists admin_users_password_hash_check;
alter table admin_users add constraint admin_users_password_hash_check check (
  password_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[0-9a-f]+\$[0-9a-f]+$'
  or password_hash ~ '^[0-9a-f]{64}$'
);
