-- Supplies: consumables a player buys in packs and brings into fights —
-- armor plates and grenades. Unlike `inventory` (own it or don't), these are
-- counts that go down as they're used.
--
-- Bought with G$ via a signed permit (player → reward pool, like a debt
-- settlement); each purchase is recorded in `supply_purchases` and in g_ledger
-- as `supply_purchase`. Free pickups dropped by enemies never touch this table.

CREATE TABLE IF NOT EXISTS player_supplies (
  wallet_address TEXT PRIMARY KEY REFERENCES players (wallet_address) ON DELETE CASCADE,
  plates         INTEGER NOT NULL DEFAULT 0 CHECK (plates >= 0),
  grenades       INTEGER NOT NULL DEFAULT 0 CHECK (grenades >= 0),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS supply_purchases (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  wallet_address TEXT NOT NULL REFERENCES players (wallet_address) ON DELETE CASCADE,
  pack           TEXT NOT NULL,
  plates         INTEGER NOT NULL DEFAULT 0,
  grenades       INTEGER NOT NULL DEFAULT 0,
  amount_g       NUMERIC(20, 8) NOT NULL,
  tx_hash        TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS supply_purchases_wallet_idx ON supply_purchases (wallet_address, created_at DESC);
