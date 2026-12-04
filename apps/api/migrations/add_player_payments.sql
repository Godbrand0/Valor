-- G$ payments players make from their own wallet through ValorRewardPool (duel
-- stakes, survival re-arms, debt repayments, withdrawals). One row per payment ref,
-- so a payment can be credited to the game exactly once. See services/payments.rs.
-- Additive + idempotent.

CREATE TABLE IF NOT EXISTS player_payments (
  ref         TEXT PRIMARY KEY,           -- 0x-hex bytes32 on-chain ref
  wallet      TEXT NOT NULL,
  purpose     TEXT NOT NULL,              -- duel_stake | rearm | debt | withdraw
  tx_hash     TEXT NOT NULL,
  sent_by     TEXT NOT NULL,              -- player | relay
  amount_wei  NUMERIC(40, 0) NOT NULL,
  fee_wei     NUMERIC(40, 0) NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS player_payments_tx ON player_payments (tx_hash);
