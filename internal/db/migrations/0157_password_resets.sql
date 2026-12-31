-- 0157_password_resets.sql: the links of "Forgot password?".
--
--   password_resets  at most one row per account, so a newer link replaces the older one. Holds the hash of the token, never the
--                    token. Rows go with the account, and a day after they expire (internal/passwordreset).
--
-- One new table. Read and written on the system pool only: whoever asks is not signed in.
-- Rollback: DROP TABLE password_resets;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS password_resets (
    user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS password_resets_expires_idx ON password_resets (expires_at);

-- Tenant isolation, like every table with a user_id (TestEveryUserTableHasTenantRLS).
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['password_resets'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
        EXECUTE format($f$
            CREATE POLICY %I ON %I
                USING (user_id = rivolt_current_user_id())
                WITH CHECK (user_id = rivolt_current_user_id())
        $f$, t || '_tenant_isolation', t);
    END LOOP;
END $$;
