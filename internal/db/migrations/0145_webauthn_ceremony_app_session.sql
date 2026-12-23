-- 0145_webauthn_ceremony_app_session.sql: adding a passkey in the iPhone app.
--
--   webauthn_ceremonies.app_session_id   the iPhone app session that began this registration; NULL for the web and for a sign-in. A registration is
--                                        finished only by the app session that began it (or by the web, for one the web began).
--
-- No foreign key: a ceremony lives five minutes, and a session that is gone can't finish one.
-- One nullable column with no default, nothing rewritten. Rollback: ALTER TABLE webauthn_ceremonies DROP COLUMN app_session_id;

SET LOCAL lock_timeout = '2s';

ALTER TABLE webauthn_ceremonies ADD COLUMN IF NOT EXISTS app_session_id UUID;
