-- 0154_trip_tomorrow.sql: the "Plug in tonight" push, the evening before a saved trip's departure.
--
--   push_subscriptions.on_trip_tomorrow  the web switch; NULL is "never touched", which reads as push.TripTomorrowDefault
--   push_apns_devices.on_trip_tomorrow   the iPhone switch, likewise
--   trip_tomorrow_alerts                 one row per (saved trip, departure) already alerted. No place, no charge. Rows go with
--                                        the trip (and the account), and after 30 days.
--
-- Metadata-only ADD COLUMNs plus one new table.
-- Rollback: DROP TABLE trip_tomorrow_alerts; ALTER TABLE push_subscriptions DROP COLUMN on_trip_tomorrow;
--           ALTER TABLE push_apns_devices DROP COLUMN on_trip_tomorrow;

SET LOCAL lock_timeout = '2s';

ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS on_trip_tomorrow BOOLEAN;
ALTER TABLE push_apns_devices  ADD COLUMN IF NOT EXISTS on_trip_tomorrow BOOLEAN;

CREATE TABLE IF NOT EXISTS trip_tomorrow_alerts (
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    saved_trip_id UUID NOT NULL REFERENCES saved_trips(id) ON DELETE CASCADE,
    depart_at     TIMESTAMPTZ NOT NULL,
    sent_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (saved_trip_id, depart_at)
);

CREATE INDEX IF NOT EXISTS trip_tomorrow_alerts_sent_idx ON trip_tomorrow_alerts (sent_at);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['trip_tomorrow_alerts'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
        EXECUTE format($f$
            CREATE POLICY %I ON %I
                USING (user_id = rivolt_current_user_id())
                WITH CHECK (user_id = rivolt_current_user_id())
        $f$, t || '_tenant_isolation', t);
    END LOOP;
END $$;
