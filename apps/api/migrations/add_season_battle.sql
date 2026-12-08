-- School battle seasons (2026-12-08)
--
-- Two or more groups compete in one season. A group's score is every member's waves
-- completed, added up (the same score the groups list shows). The group with the
-- highest score wins the whole pool, and the season's split runs down that group's
-- best members. NULL = not a battle.
--
-- A group can only win if at least battle_min_players of its members play (clear a
-- wave). If no group gets there, nobody is paid.
--
-- Only members of the competing groups can play a battle season, so nobody can bank
-- waves first and pick the winning school later.
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS battle_group_ids UUID[];
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS battle_min_players INT;
-- The sign-up target each group is asked to reach before the battle opens. A public
-- goal, not a gate: the battle opens on time either way.
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS battle_min_signups INT;

-- "I'm in" for one battle. Group membership is permanent, so it cannot say who is
-- turning up this time. A sign-up counts for whichever competing group the wallet is
-- in, which is why the group is not stored here.
CREATE TABLE IF NOT EXISTS season_signups (
    season_id      UUID NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
    wallet_address TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (season_id, wallet_address)
);
