-- 0147_own_trips.sql
--
-- Road trips a person puts together from drives and charges they pick. Automatic trips are still worked out on every read and never stored.
--
-- own_trip_items holds the choice: the activity's own id (drives.external_id / charges.external_id) and the stretch of time it covered when it was
-- picked. An id carries its start time, so a row that is merged, split, rebuilt or imported again can come back under another id: the stretch finds
-- it (internal/ledger/owntrips.go). There is deliberately no foreign key to drives or charges: a deleted row must not quietly change the choice.
-- The primary key is the rule that an activity belongs to one own trip at most.
--
-- vehicle_id is the Rivian vehicle id, as the ledger names a truck. New and empty: nothing reads them before this release.
-- Rollback: revert the code; the tables can stay.
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS own_trips (
    user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id         UUID        NOT NULL DEFAULT gen_random_uuid(),
    vehicle_id TEXT        NOT NULL,
    title      TEXT        NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, id)
);

CREATE TABLE IF NOT EXISTS own_trip_items (
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vehicle_id  TEXT        NOT NULL,
    kind        TEXT        NOT NULL CHECK (kind IN ('drive', 'charge')),
    activity_id TEXT        NOT NULL,
    trip_id     UUID        NOT NULL,
    started_at  TIMESTAMPTZ NOT NULL,
    ended_at    TIMESTAMPTZ NOT NULL CHECK (ended_at >= started_at),
    PRIMARY KEY (user_id, vehicle_id, kind, activity_id),
    FOREIGN KEY (user_id, trip_id) REFERENCES own_trips (user_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS own_trip_items_trip ON own_trip_items (user_id, trip_id);
CREATE INDEX IF NOT EXISTS own_trip_items_time ON own_trip_items (user_id, started_at);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
ALTER TABLE own_trips ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_trips_tenant_isolation ON own_trips;
CREATE POLICY own_trips_tenant_isolation ON own_trips
    USING (user_id = rivolt_current_user_id())
    WITH CHECK (user_id = rivolt_current_user_id());
ALTER TABLE own_trip_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_trip_items_tenant_isolation ON own_trip_items;
CREATE POLICY own_trip_items_tenant_isolation ON own_trip_items
    USING (user_id = rivolt_current_user_id())
    WITH CHECK (user_id = rivolt_current_user_id());
