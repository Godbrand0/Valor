-- Verification became a rule for every action. Players already in the game are not
-- held to it; everyone who signs up after this runs is. Runs once.
ALTER TABLE players ADD COLUMN IF NOT EXISTS grandfathered BOOLEAN NOT NULL DEFAULT false;

-- Left out: the 2026-08-16 referral-farming bot accounts (recruited by the three
-- blocked wallets, or created during the attack and never played).
UPDATE players p SET grandfathered = true
WHERE NOT EXISTS (
        SELECT 1 FROM referrals r
        WHERE r.referred_wallet = p.wallet_address
          AND r.referrer_wallet IN (
              '0x03fa336e3772c80a90238edee4f34502e9efaadf',
              '0x4fe207375e0c7bff67d94322e65cfac251366d61',
              '0x8a408c186a29abade67cbedc14e67c5ddac6c380'))
  AND NOT (p.created_at >= '2026-08-16 05:00+00' AND p.created_at < '2026-08-16 12:00+00'
           AND p.xp = 0 AND p.wins = 0 AND p.losses = 0 AND p.pve_level = 0);
