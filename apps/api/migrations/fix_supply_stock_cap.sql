-- MAX_STOCK dropped from 99 to 10 (handlers/supplies.rs). Clamp existing rows down
-- to the new cap now, rather than leaving players who stocked up under the old
-- cap sitting above it until their next unrelated purchase silently clamps them
-- (the buy UPSERT writes LEAST(current + delta, MAX_STOCK) to BOTH columns every
-- time, even the one the pack being bought doesn't touch).
UPDATE player_supplies SET plates = LEAST(plates, 10), grenades = LEAST(grenades, 10)
WHERE plates > 10 OR grenades > 10;
