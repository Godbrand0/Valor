-- Vanguard Rifle — weekly weapon drop (2026-12-08)
--
-- A single new assault rifle, on sale for ONE WEEK ONLY (this calendar week:
-- Tue 8 Dec -> Sun 13 Dec 2026, West Africa Time), priced below the Valor
-- Prototype but tuned to match its sustained DPS with a bigger magazine and
-- faster reload — built for clearing more waves per life, which is exactly
-- what decides the live School Battle (most total waves wins).
--
-- The UUID is FIXED and mirrored in apps/web/src/lib/guns.ts (GUN_ITEM_ID) and
-- in contracts/script/RegisterVanguardRifle.s.sol. All three must agree or a
-- purchased item won't resolve to a gun in the fight.
--
-- ⚠️ on_chain_id 34 must ALSO be registered on ValorItems + ValorMarketplace
-- before this can be bought — a purchase builds a permit against the on-chain
-- listing, so an unregistered item reverts. See
-- contracts/script/RegisterVanguardRifle.s.sol. Once live, spotlight it via the
-- Weapon Drops admin panel (/admin/weapon-drops) so it gets the shop banner.
INSERT INTO items (id, on_chain_id, name, description, rarity, category, stat_boost, price_g, image_url, weapon_stats, sale_ends_at)
VALUES
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 34, 'Vanguard Rifle',
   'A standard-issue tactical carbine, tuned for sustained pushes — bigger magazine, faster reload than the Prototype, for less G$. Built to clear waves, not just fights. On sale this week only.',
   'epic', 'weapon', 48, 1000, '',
   '{"slot":"primary","tier":11,"gun_id":"vanguard_rifle"}'::jsonb,
   TIMESTAMPTZ '2026-12-13 22:59:00+00')
ON CONFLICT (on_chain_id) DO UPDATE
  SET name         = EXCLUDED.name,
      description  = EXCLUDED.description,
      rarity       = EXCLUDED.rarity,
      price_g      = EXCLUDED.price_g,
      weapon_stats = EXCLUDED.weapon_stats,
      sale_ends_at = EXCLUDED.sale_ends_at;
