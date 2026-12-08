-- Weekly Weapon Drop (2026-12-08)
--
-- Spotlights one already-registered marketplace weapon per week: a
-- (item_id, starts_at, ends_at) row, resolved the same way referral
-- campaigns pick "current" (active, else the most recently started one, so
-- a drop that just ended keeps showing instead of going blank). Purchasing
-- is unchanged — still /items/:id/purchase-relay against the same items
-- row — this table only decides which item gets the spotlight banner and
-- when. The weapon itself still goes through the existing migration +
-- forge-script registration flow before it can be picked here.
CREATE TABLE IF NOT EXISTS weapon_drops (
    id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    item_id    UUID NOT NULL REFERENCES items(id),
    starts_at  TIMESTAMPTZ NOT NULL,
    ends_at    TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE weapon_drops DROP CONSTRAINT IF EXISTS weapon_drops_window;
ALTER TABLE weapon_drops ADD CONSTRAINT weapon_drops_window
    CHECK (ends_at > starts_at);

CREATE INDEX IF NOT EXISTS idx_weapon_drops_window ON weapon_drops (starts_at, ends_at);
