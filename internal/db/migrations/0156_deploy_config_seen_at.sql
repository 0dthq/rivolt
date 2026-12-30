-- 0156_deploy_config_seen_at.sql — when a pod last said it is still running
-- (deployconfig.Touch, every few minutes), so the Deploy config page can tell
-- the pods that run now from ones that were replaced. Rows written before
-- this stop counting as running once nothing has touched them.
-- Rollback: ALTER TABLE deploy_config_reports DROP COLUMN IF EXISTS seen_at;
SET LOCAL lock_timeout = '5s';
ALTER TABLE deploy_config_reports ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
