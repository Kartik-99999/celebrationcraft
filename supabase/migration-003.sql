-- CelebrationCraft 2.0 — migration 003: expired site status
-- Run AFTER schema.sql / migration-002.sql on existing databases.
-- Fresh installs get 'expired' from schema.sql directly.
alter table sites drop constraint if exists sites_status_check;
alter table sites add constraint sites_status_check
  check (status in ('published', 'unpublished', 'deleted', 'expired'));
