-- 0143_app_stepup.sql: a fresh sign-in made for one action in the iPhone app (step-up).
--
--   app_stepup_requests   one row per action the app asks to confirm: whose, from which app session, for which purpose, and the app's PKCE
--                         challenge. The browser that opens the start link first is bound to the row; the sign-in it completes writes who signed
--                         in; the confirm page then makes one code, which the action spends (the row is deleted).
--   app_stepup_trips      one row per trip to a sign-in provider for such a request, keyed by the hash of that trip's OAuth state and spent by the
--                         one callback that presents it.
--
-- Only keyed hashes of the start value, the browser secret, the OAuth state, the code and (for a Rivian account) the email are stored. Rows live
-- ten minutes and are swept a day later by retention. They go with the account and with the app session.
--
-- Two new tables, nothing else touched. Rollback: DROP TABLE app_stepup_trips; DROP TABLE app_stepup_requests;

SET LOCAL lock_timeout = '2s'; -- the foreign keys lock users and sessions for a moment

CREATE TABLE IF NOT EXISTS app_stepup_requests (
    id                UUID        PRIMARY KEY,
    user_id           UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_session_id    UUID        NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    purpose           TEXT        NOT NULL,
    challenge         TEXT        NOT NULL,
    subject_hash      BYTEA,
    start_hash        BYTEA       NOT NULL UNIQUE,
    browser_hash      BYTEA       UNIQUE,
    created_at        TIMESTAMPTZ NOT NULL,
    expires_at        TIMESTAMPTZ NOT NULL,
    verified_user     UUID,
    verified_provider TEXT,
    verified_at       TIMESTAMPTZ,
    code_hash         BYTEA       UNIQUE,
    code_expires_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS app_stepup_requests_user_id_idx ON app_stepup_requests (user_id);
CREATE INDEX IF NOT EXISTS app_stepup_requests_app_session_id_idx ON app_stepup_requests (app_session_id);
CREATE INDEX IF NOT EXISTS app_stepup_requests_expires_at_idx ON app_stepup_requests (expires_at);

CREATE TABLE IF NOT EXISTS app_stepup_trips (
    state_hash BYTEA       PRIMARY KEY,
    request_id UUID        NOT NULL REFERENCES app_stepup_requests(id) ON DELETE CASCADE,
    user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider   TEXT        NOT NULL,
    started_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS app_stepup_trips_request_id_idx ON app_stepup_trips (request_id);
CREATE INDEX IF NOT EXISTS app_stepup_trips_user_id_idx ON app_stepup_trips (user_id);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS). Asking for a code and spending one run as the user; the
-- browser's part runs before any user is known, so it uses the system pool, as the app sign-in does.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['app_stepup_requests', 'app_stepup_trips'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
        EXECUTE format($f$
            CREATE POLICY %I ON %I
                USING (user_id = rivolt_current_user_id())
                WITH CHECK (user_id = rivolt_current_user_id())
        $f$, t || '_tenant_isolation', t);
    END LOOP;
END $$;
