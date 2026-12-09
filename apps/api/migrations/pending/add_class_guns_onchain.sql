-- Class weapons go on-chain: Breacher 12 (item 35) and Longhorn .44 (item 36).
--
-- add_class_guns.sql seeded both with on_chain_id NULL because registering a new
-- item needs the Safe (ValorItems + ValorMarketplace are Safe-owned —
-- HandOverCeloToSafe.s.sol). This just points the existing rows at their
-- on-chain ids once that Safe batch has actually run; it does NOT register
-- anything itself. Until contracts/script/RegisterClassGuns.s.sol's calls have
-- landed on-chain, running this migration makes purchases start building a G$
-- permit against a listing that doesn't exist yet, which reverts at checkout —
-- deploy this only after the Safe transaction is confirmed.
--
-- Prices mirror RegisterClassGuns.s.sol (300 / 400 G$) and must keep matching:
-- items.price_g and the on-chain listing are two halves of the same permit.
UPDATE items SET on_chain_id = 35 WHERE id = 'dddd0001-dddd-4ddd-8ddd-ddddddddd001'::uuid AND on_chain_id IS NULL;
UPDATE items SET on_chain_id = 36 WHERE id = 'dddd0002-dddd-4ddd-8ddd-ddddddddd002'::uuid AND on_chain_id IS NULL;
