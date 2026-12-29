-- 0150_own_charger_hosts.sql
--
-- The business names looked up once for a charge with "Which charger was this?" open, so the places file is not read again on the next
-- visit. NULL: not looked up. Derived from public data; it goes with the charge.
--
-- Additive: nothing reads it before this release. Rollback: revert the code; the column can stay.
SET LOCAL lock_timeout = '2s';

ALTER TABLE charges ADD COLUMN IF NOT EXISTS own_charger_hosts JSONB;
