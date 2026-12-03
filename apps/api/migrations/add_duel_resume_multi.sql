-- Duels: a player may have several open duels at once (the API caps it), and may
-- resume a duel run they started but never finished. Additive + idempotent.

DROP INDEX IF EXISTS idx_duels_one_open_per_challenger;

-- How many times each side restarted its run (a resume issues a fresh run token).
ALTER TABLE duels ADD COLUMN IF NOT EXISTS challenger_resumes INT NOT NULL DEFAULT 0;
ALTER TABLE duels ADD COLUMN IF NOT EXISTS opponent_resumes   INT NOT NULL DEFAULT 0;
