-- 0148_saved_trip_versions.sql
--
-- What a saved trip held before it was overwritten, so it can be brought back whatever a page or an app stored over it. The newest few per trip
-- (trips.KeptVersions), written in the transaction that overwrites the trip and gone with the trip or the account.
--
-- advice is kept with the plan: the app's save names none, so each of its updates would otherwise lose it for good.
--
-- New and empty: nothing reads it before this release, and saved_trips itself is not changed. Rollback: revert the code; the table can stay.
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS saved_trip_versions (
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    trip_id     UUID        NOT NULL REFERENCES saved_trips(id) ON DELETE CASCADE,
    id          UUID        NOT NULL DEFAULT gen_random_uuid(),
    name        TEXT        NOT NULL,
    inputs      JSONB       NOT NULL,
    plan        JSONB,
    advice      JSONB,
    saved_at    TIMESTAMPTZ NOT NULL, -- when this content was stored: the trip's updated_at at the time
    replaced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, trip_id, id)
);

-- The primary key starts with user_id: this one is for the delete that follows a trip's, and for the newest few of a trip.
CREATE INDEX IF NOT EXISTS saved_trip_versions_trip ON saved_trip_versions (trip_id, replaced_at DESC);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
ALTER TABLE saved_trip_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS saved_trip_versions_tenant_isolation ON saved_trip_versions;
CREATE POLICY saved_trip_versions_tenant_isolation ON saved_trip_versions
    USING (user_id = rivolt_current_user_id())
    WITH CHECK (user_id = rivolt_current_user_id());
