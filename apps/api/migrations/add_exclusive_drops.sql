-- Exclusive weapon drops (2026-12-09)
--
-- A drop used to only spotlight a weapon that was in the shop anyway. An
-- EXCLUSIVE drop is the only time its weapon can be bought: before the window it
-- is teased (a silhouette, `teaser_hours` ahead of the reveal), during it it's on
-- sale with limited stock, after it it's vaulted until an admin schedules it a
-- new window (not for good — exclusive_gate reads whatever rows exist, so a
-- fresh row un-vaults it). Owners keep it and carry an edition badge. Enforced
-- in handlers/weapon_drops.rs (exclusive_gate), which every purchase path calls.
--
-- Existing rows keep exclusive = false: a plain spotlight stays a spotlight, and
-- so does every drop an admin schedules from here on unless they opt in.
ALTER TABLE weapon_drops ADD COLUMN IF NOT EXISTS exclusive    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE weapon_drops ADD COLUMN IF NOT EXISTS teaser_hours INT     NOT NULL DEFAULT 24;
ALTER TABLE weapon_drops ADD COLUMN IF NOT EXISTS edition      INT;

ALTER TABLE weapon_drops DROP CONSTRAINT IF EXISTS weapon_drops_teaser_hours;
ALTER TABLE weapon_drops ADD CONSTRAINT weapon_drops_teaser_hours CHECK (teaser_hours BETWEEN 0 AND 168);

-- No drop is scheduled here. When an admin wants to run the Breacher 12 or
-- Longhorn .44 (or anything else) as an exclusive drop, they pick the dates
-- themselves on the weapon-drops admin page.
