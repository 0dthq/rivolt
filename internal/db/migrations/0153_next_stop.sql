-- 0153_next_stop.sql: the "enough to drive on" push.
--
--   next_stop_switches   the saved trips the person switched it on for, and when
--   next_stop_alerts     one row per (saved trip, planned visit of a charge stop) the truck charged at short of the plan:
--                        short_at when it was last seen short, sent_at when the alert went. stop_key is day, waypoint
--                        and coordinates in the saved plan. Rows go with the trip (and the account).
--
-- Two new tables, nothing else touched.
-- Rollback: DROP TABLE next_stop_alerts; DROP TABLE next_stop_switches;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS next_stop_switches (
    saved_trip_id UUID PRIMARY KEY REFERENCES saved_trips(id) ON DELETE CASCADE,
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    enabled_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS next_stop_switches_user_idx ON next_stop_switches (user_id);

CREATE TABLE IF NOT EXISTS next_stop_alerts (
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    saved_trip_id UUID NOT NULL REFERENCES saved_trips(id) ON DELETE CASCADE,
    stop_key      TEXT NOT NULL,
    short_at      TIMESTAMPTZ NOT NULL,
    sent_at       TIMESTAMPTZ,
    PRIMARY KEY (saved_trip_id, stop_key)
);
CREATE INDEX IF NOT EXISTS next_stop_alerts_user_idx ON next_stop_alerts (user_id, short_at);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['next_stop_switches','next_stop_alerts'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
        EXECUTE format($f$
            CREATE POLICY %I ON %I
                USING (user_id = rivolt_current_user_id())
                WITH CHECK (user_id = rivolt_current_user_id())
        $f$, t || '_tenant_isolation', t);
    END LOOP;
END $$;
