-- 0157_ad_source.sql — whether an account made in the iPhone app came from an Apple ad
--
-- Set once, for a new account: the app sends Apple's attribution token, the server asks Apple (internal/api/ad_source.go) and keeps
-- only "came from an Apple ad" with Apple's campaign and keyword numbers. The token is never stored. NULL: never asked, not from
-- an ad, or Apple did not answer. ad_askable is false for every account that existed when this ran, so none is ever asked. Readable by the reporting role (grafana_ro) with the rest of users.
--
-- Rollback: ALTER TABLE users DROP COLUMN ad_askable, DROP COLUMN ad_asked_at, DROP COLUMN ad_from_apple, DROP COLUMN ad_campaign_id, DROP COLUMN ad_keyword_id;
SET LOCAL lock_timeout = '2s';

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS ad_asked_at timestamptz,
    ADD COLUMN IF NOT EXISTS ad_from_apple boolean,
    ADD COLUMN IF NOT EXISTS ad_campaign_id bigint,
    ADD COLUMN IF NOT EXISTS ad_keyword_id bigint,
    ADD COLUMN IF NOT EXISTS ad_askable boolean NOT NULL DEFAULT false;

ALTER TABLE users ALTER COLUMN ad_askable SET DEFAULT true;
