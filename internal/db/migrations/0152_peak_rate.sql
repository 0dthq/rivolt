-- 0152_peak_rate.sql: the "charging at the peak rate" push.
--
--   push_subscriptions.on_peak_rate  the web switch, ON by default: it only ever fires for an account that set its off-peak hours
--   push_apns_devices.on_peak_rate   the iPhone switch, likewise
--   peak_rate_alerts                 one row per (vehicle, plug-in) already alerted; plugged_after is the last recorded moment the truck
--                                    was not plugged in. No place, no rate. Rows go with the vehicle (and the account), and after 30 days.
--
-- Metadata-only ADD COLUMNs plus one new table.
-- Rollback: DROP TABLE peak_rate_alerts; ALTER TABLE push_subscriptions DROP COLUMN on_peak_rate;
--           ALTER TABLE push_apns_devices DROP COLUMN on_peak_rate;

SET LOCAL lock_timeout = '5s';

ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS on_peak_rate BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE push_apns_devices  ADD COLUMN IF NOT EXISTS on_peak_rate BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS peak_rate_alerts (
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vehicle_id    UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    plugged_after TIMESTAMPTZ NOT NULL,
    sent_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (vehicle_id, plugged_after)
);

CREATE INDEX IF NOT EXISTS peak_rate_alerts_sent_idx ON peak_rate_alerts (sent_at);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['peak_rate_alerts'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
        EXECUTE format($f$
            CREATE POLICY %I ON %I
                USING (user_id = rivolt_current_user_id())
                WITH CHECK (user_id = rivolt_current_user_id())
        $f$, t || '_tenant_isolation', t);
    END LOOP;
END $$;
