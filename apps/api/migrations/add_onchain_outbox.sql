-- Signed records waiting to land on-chain. The backend signs a record (a battle, a
-- run start, a character claim, a reward) that any wallet may submit; the player's
-- own wallet sends it first, so they are the transaction sender, and the relay sends
-- the same calldata if they haven't within a grace period. One row per record.
-- See services/outbox.rs. Additive + idempotent.

CREATE TABLE IF NOT EXISTS onchain_outbox (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  kind        TEXT NOT NULL,           -- character | battle | attempt | rank_up | reward_main | reward_endless
  record_id   TEXT NOT NULL,           -- 0x-hex bytes32: record id, or the payout ref for rewards
  wallet      TEXT NOT NULL,           -- the player this record is for (who should send it)
  to_addr     TEXT NOT NULL,
  data        TEXT NOT NULL,           -- 0x-hex calldata, signature included
  meta        JSONB NOT NULL DEFAULT '{}'::jsonb,  -- what to update once it lands
  status      TEXT NOT NULL DEFAULT 'issued',      -- issued | player_sent | landed | relayed | failed
  sent_by     TEXT,                    -- 'player' | 'relay' once landed
  tx_hash     TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ,
  landed_at   TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS onchain_outbox_record ON onchain_outbox (kind, record_id);
CREATE INDEX IF NOT EXISTS onchain_outbox_open ON onchain_outbox (status, created_at)
  WHERE status IN ('issued', 'player_sent');
CREATE INDEX IF NOT EXISTS onchain_outbox_wallet_open ON onchain_outbox (wallet, created_at)
  WHERE status IN ('issued', 'player_sent');

-- Gas top-ups for play (player-sent records), separate budget from the UBI-claim drip.
ALTER TABLE gas_topups ADD COLUMN IF NOT EXISTS play_day       DATE;
ALTER TABLE gas_topups ADD COLUMN IF NOT EXISTS play_day_wei   NUMERIC(40, 0) NOT NULL DEFAULT 0;
ALTER TABLE gas_topups ADD COLUMN IF NOT EXISTS play_total_wei NUMERIC(40, 0) NOT NULL DEFAULT 0;
