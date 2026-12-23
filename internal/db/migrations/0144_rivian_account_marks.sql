-- 0144_rivian_account_marks.sql: which Rivian account a user last connected, for connecting one in the iPhone app.
--
--   rivian_account_marks   one row per user: the keyed hash of the email of the Rivian account last connected. Written in the transaction that
--                          stores the Rivian session, from the web and the app. Signing in again to the same account needs no step-up in the app;
--                          a different one does. Removed when the user disconnects.
--   app_rivian_approvals   one row per user and app session: a step-up was spent to connect the account with this email hash. Ten minutes, because one
--                          Rivian sign-in is several requests (password, code, a retry). Removed by the save that connects the account.
--
-- Users connected before this have no mark: their first sign-in in the app asks for a step-up once.
-- Two new tables, nothing else touched. Rollback: DROP TABLE app_rivian_approvals; DROP TABLE rivian_account_marks;

SET LOCAL lock_timeout = '2s'; -- the foreign keys lock users and sessions for a moment

CREATE TABLE IF NOT EXISTS rivian_account_marks (
    user_id    UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email_hash BYTEA       NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_rivian_approvals (
    user_id        UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_session_id UUID        NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    email_hash     BYTEA       NOT NULL,
    expires_at     TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id, app_session_id)
);

CREATE INDEX IF NOT EXISTS app_rivian_approvals_app_session_id_idx ON app_rivian_approvals (app_session_id);
CREATE INDEX IF NOT EXISTS app_rivian_approvals_expires_at_idx ON app_rivian_approvals (expires_at);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['rivian_account_marks', 'app_rivian_approvals'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
        EXECUTE format($f$
            CREATE POLICY %I ON %I
                USING (user_id = rivolt_current_user_id())
                WITH CHECK (user_id = rivolt_current_user_id())
        $f$, t || '_tenant_isolation', t);
    END LOOP;
END $$;
