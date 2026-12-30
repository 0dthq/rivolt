-- 0151_tire_low_on.sql
--
-- The low-tire alert is on unless the person turns it off (owner, Dec 29 2026). Migration 0106 added both switches as OFF, when no
-- released page or app had a control for them, so no stored OFF is anyone's choice.
--
-- Rollback: ALTER COLUMN on_tire_low SET DEFAULT FALSE on both tables; the stored values can stay, nothing is sent without
-- RIVOLT_TIRE_LOW_PUSH.
-- da-ack: backfill-in-migration one flag on the push device tables (a row per browser or iPhone that turned notifications on); 0106 wrote the OFF nobody chose.
SET LOCAL lock_timeout = '2s';

ALTER TABLE push_subscriptions ALTER COLUMN on_tire_low SET DEFAULT TRUE;
ALTER TABLE push_apns_devices  ALTER COLUMN on_tire_low SET DEFAULT TRUE;
UPDATE push_subscriptions SET on_tire_low = TRUE WHERE NOT on_tire_low;
UPDATE push_apns_devices  SET on_tire_low = TRUE WHERE NOT on_tire_low;
