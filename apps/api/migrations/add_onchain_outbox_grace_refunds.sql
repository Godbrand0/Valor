-- Follows add_onchain_outbox.sql (already applied). Additive + idempotent.

-- Per-record grace: when the relay may send a record the player hasn't. Gameplay
-- uses minutes; prizes a day, so a winner can claim it themselves next time they play.
ALTER TABLE onchain_outbox ADD COLUMN IF NOT EXISTS relay_after TIMESTAMPTZ NOT NULL DEFAULT now() + interval '3 minutes';
CREATE INDEX IF NOT EXISTS onchain_outbox_due ON onchain_outbox (relay_after) WHERE status IN ('issued', 'player_sent');

-- Gas refunds: what players spent on their own records, and what we gave back.
ALTER TABLE gas_topups ADD COLUMN IF NOT EXISTS play_spent_wei    NUMERIC(40, 0) NOT NULL DEFAULT 0;
ALTER TABLE gas_topups ADD COLUMN IF NOT EXISTS play_refunded_wei NUMERIC(40, 0) NOT NULL DEFAULT 0;
