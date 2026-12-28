-- 0146_trip_names.sql
--
-- The name a user gives a road trip (the whole-trip page). Trips are not stored: they are worked out from drives and charges on every read, and a
-- trip's id is its first drive's. A late, merged or deleted drive can change that id, so a name is kept with the truck and the stretch of time
-- the trip covered when it was named, and belongs to the trip that covers more than half of that stretch (internal/api/trip_names.go).
--
-- vehicle_id is the Rivian vehicle id, as the ledger names a truck. New and empty: nothing reads it before this release.
-- Rollback: revert the code; the table can stay.
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS trip_names (
    user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vehicle_id TEXT        NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at   TIMESTAMPTZ NOT NULL CHECK (ended_at > started_at),
    name       TEXT        NOT NULL CHECK (name <> ''),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- The whole stretch: after a split, the first part begins when the trip did, and naming it must not replace the longer part's name.
    PRIMARY KEY (user_id, vehicle_id, started_at, ended_at)
);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
ALTER TABLE trip_names ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS trip_names_tenant_isolation ON trip_names;
CREATE POLICY trip_names_tenant_isolation ON trip_names
    USING (user_id = rivolt_current_user_id())
    WITH CHECK (user_id = rivolt_current_user_id());
