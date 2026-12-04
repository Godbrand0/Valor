-- Class weapons: the Breacher 12 pump shotgun and the Longhorn .44 revolver.
--
-- Sold OFF-CHAIN (on_chain_id NULL — registering a new on-chain item needs the
-- Safe), but unlike the older off-chain items they are CHARGED: the purchase relay
-- takes the price in G$ through the player-payments path (handlers/items.rs, a
-- weapon with no on-chain listing). Fixed UUIDs mirror lib/guns.ts GUN_ITEM_ID.
-- Stats in weapon_stats mirror engine/combat/GunStats.ts (display only; the
-- engine's catalogue is authoritative in a fight).
INSERT INTO items (
    id, on_chain_id, name, description, rarity, category,
    stat_boost, price_g, image_url, layer_type, layer_asset_url,
    total_supply, remaining_supply, weapon_stats
) VALUES
  ('dddd0001-dddd-4ddd-8ddd-ddddddddd001'::uuid, NULL, 'Breacher 12',
   'Pump shotgun. Eight pellets a pull — owns the doorway, useless across a yard.',
   'rare', 'weapon', 70, 300.00000000, '', NULL, NULL, NULL, NULL,
   '{"gun_id": "breacher", "damage": 15, "pellets": 8, "fireRate": 72, "accuracy": 0.7, "range": 5, "magazine": 6, "reloadTime": 2.6, "critChance": 0.04, "critMult": 1.5, "projectileSpeed": 30}'::jsonb),
  ('dddd0002-dddd-4ddd-8ddd-ddddddddd002'::uuid, NULL, 'Longhorn .44',
   'Heavy revolver for your pistol slot. Six rounds, each hitting like a marksman''s.',
   'epic', 'weapon', 65, 400.00000000, '', NULL, NULL, NULL, NULL,
   '{"gun_id": "longhorn", "damage": 46, "fireRate": 120, "accuracy": 0.88, "range": 11, "magazine": 6, "reloadTime": 2.3, "critChance": 0.18, "critMult": 2.0, "projectileSpeed": 36}'::jsonb)
ON CONFLICT (id) DO NOTHING;
