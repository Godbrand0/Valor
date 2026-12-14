-- Class weapons go on-chain: Breacher 12 (item 35) and Longhorn .44 (item 36).
--
-- add_class_guns.sql seeded both with on_chain_id NULL because registering a new
-- item needs the Safe (ValorItems + ValorMarketplace are Safe-owned —
-- HandOverCeloToSafe.s.sol). The Safe batch from
-- contracts/script/RegisterClassGuns.s.sol confirmed on-chain 2026-12-10
-- (tx 0xd47b1a98e9b1bb3105bb9f7efe2906755118213a777310b0d3b724465afd2f23):
-- item 35 listed at 300 G$, item 36 at 400 G$, both active. This just points
-- the existing rows at those on-chain ids; it does not register anything.
--
-- Prices mirror the on-chain listings (300 / 400 G$) and must keep matching:
-- items.price_g and the on-chain listing are two halves of the same permit.
UPDATE items SET on_chain_id = 35 WHERE id = 'dddd0001-dddd-4ddd-8ddd-ddddddddd001'::uuid AND on_chain_id IS NULL;
UPDATE items SET on_chain_id = 36 WHERE id = 'dddd0002-dddd-4ddd-8ddd-ddddddddd002'::uuid AND on_chain_id IS NULL;
