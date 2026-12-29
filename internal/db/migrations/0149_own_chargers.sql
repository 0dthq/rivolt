-- 0149_own_chargers.sql
--
-- Fast chargers a person named themselves ("Which charger was this?"), and the charges that carry one of those names. The position is the
-- position of the charge it was named from: it is the person's data and is only ever read back to them.
--
-- own_charger_skip: the person was asked about this charge and said no. own_charger_filled: the name was put on an older charge by "name
-- the earlier ones too", so it can be undone. own_charger_set_network: naming also filled the empty network, so undo may clear it again.
-- own_charger_was_asking: that also closed the open "which network?" question, so undo opens it again.
--
-- Additive: nothing reads these before this release. Rollback: revert the code; the table and columns can stay.
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS own_chargers (
    user_id      UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id           UUID             NOT NULL DEFAULT gen_random_uuid(),
    name         TEXT             NOT NULL,
    network      TEXT             NOT NULL DEFAULT '',
    lat          DOUBLE PRECISION NOT NULL,
    lon          DOUBLE PRECISION NOT NULL,
    max_power_kw DOUBLE PRECISION NOT NULL DEFAULT 0, -- the most a charge there reached: "at least"
    created_at   TIMESTAMPTZ      NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, id)
);

ALTER TABLE own_chargers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_chargers_tenant_isolation ON own_chargers;
CREATE POLICY own_chargers_tenant_isolation ON own_chargers
    USING (user_id = rivolt_current_user_id())
    WITH CHECK (user_id = rivolt_current_user_id());

ALTER TABLE charges ADD COLUMN IF NOT EXISTS own_charger_id UUID;
ALTER TABLE charges ADD COLUMN IF NOT EXISTS own_charger_skip BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE charges ADD COLUMN IF NOT EXISTS own_charger_filled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE charges ADD COLUMN IF NOT EXISTS own_charger_set_network BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE charges ADD COLUMN IF NOT EXISTS own_charger_was_asking BOOLEAN NOT NULL DEFAULT FALSE;
