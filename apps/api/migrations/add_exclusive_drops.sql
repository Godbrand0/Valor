-- Exclusive weapon drops (2026-12-09)
--
-- A drop used to only spotlight a weapon that was in the shop anyway. An
-- EXCLUSIVE drop is the only time its weapon can be bought: before the window it
-- is teased (a silhouette, `teaser_hours` ahead of the reveal), during it it's on
-- sale with limited stock, after it it's vaulted for good. Owners keep it and
-- carry an edition badge. Enforced in handlers/weapon_drops.rs (exclusive_gate),
-- which every purchase path calls.
--
-- Existing rows keep exclusive = false: a plain spotlight stays a spotlight.
ALTER TABLE weapon_drops ADD COLUMN IF NOT EXISTS exclusive    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE weapon_drops ADD COLUMN IF NOT EXISTS teaser_hours INT     NOT NULL DEFAULT 24;
ALTER TABLE weapon_drops ADD COLUMN IF NOT EXISTS edition      INT;

ALTER TABLE weapon_drops DROP CONSTRAINT IF EXISTS weapon_drops_teaser_hours;
ALTER TABLE weapon_drops ADD CONSTRAINT weapon_drops_teaser_hours CHECK (teaser_hours BETWEEN 0 AND 168);

-- The first two exclusive drops: the Breacher 12 (next week) and the Longhorn .44
-- (the week after). 72 hours live each, teased for 24 hours before, 500 units.
-- Times are 18:00 UTC; move them with the admin endpoints, not a new migration.
--
-- Stock: 500 per gun, less whatever was already sold while they were ordinary
-- shop items (those owners keep them). Only set where no limit exists yet, so a
-- re-run never refills a drop.
UPDATE items
   SET total_supply = 500,
       remaining_supply = GREATEST(0, 500 - (SELECT count(*) FROM inventory WHERE inventory.item_id = items.id))
 WHERE id IN ('dddd0001-dddd-4ddd-8ddd-ddddddddd001'::uuid, 'dddd0002-dddd-4ddd-8ddd-ddddddddd002'::uuid)
   AND total_supply IS NULL;

INSERT INTO weapon_drops (item_id, starts_at, ends_at, exclusive, teaser_hours, edition)
SELECT v.item_id, v.starts_at, v.ends_at, true, 24,
       (SELECT count(*) FROM weapon_drops WHERE exclusive) + v.n
  FROM (VALUES
    ('dddd0001-dddd-4ddd-8ddd-ddddddddd001'::uuid, '2026-12-14 18:00:00+00'::timestamptz, '2026-12-17 18:00:00+00'::timestamptz, 1),
    ('dddd0002-dddd-4ddd-8ddd-ddddddddd002'::uuid, '2026-12-21 18:00:00+00'::timestamptz, '2026-12-24 18:00:00+00'::timestamptz, 2)
  ) AS v(item_id, starts_at, ends_at, n)
 WHERE EXISTS (SELECT 1 FROM items WHERE id = v.item_id)
   AND NOT EXISTS (SELECT 1 FROM weapon_drops d WHERE d.item_id = v.item_id AND d.exclusive);
