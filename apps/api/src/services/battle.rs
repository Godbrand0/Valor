use std::time::Instant;

const XP_WIN: i32 = 100;
const XP_LOSS: i32 = 30;

/// Base XP for a single non-Campaign fight, win or loss.
pub fn fight_xp(won: bool) -> i32 {
    if won { XP_WIN } else { XP_LOSS }
}

/// Deterministic damage calculation for testing — no RNG variance.
pub fn calc_damage_det(attack: i32, defense: i32, base: f64, ignore_defense: bool, incoming_mult: f64) -> i32 {
    if incoming_mult <= 0.0 {
        return 0;
    }
    let effective_defense = if ignore_defense { 0 } else { defense };
    let stat_mod = 1.0 + (attack - effective_defense) as f64 * 0.01;
    (base * stat_mod * incoming_mult).max(1.0) as i32
}

/// Server-side state for an in-progress real-time (live) fight. Issued by
/// `/battles/fight/start` and consumed once by `/battles/fight/complete`.
///
/// This is the anti-forgery anchor for the live earn loop: the wallet and the
/// Campaign level are fixed HERE by the server (the client can no longer assert
/// them at completion), the start time is server-measured (so a fight's real
/// duration can be validated instead of trusting a client-reported number), and
/// the `/start` handler enforces sequential Campaign unlock so an op can't be
/// skipped. Lives in `AppState::live_fight_sessions`.
pub struct LiveFightSession {
    pub wallet:     String,
    /// The Campaign op being played (1-based), or None for a non-Campaign fight.
    pub level:      Option<i32>,
    pub created_at: Instant,
}

/// Server-authoritative state for an in-progress Endless run. The server OWNS the wave
/// count — the client only asks "I cleared the next wave"; it can never assert a number
/// or skip ahead. Combined with a minimum time-per-wave, this is what makes it safe to
/// pay real G$ per wave. Lives in `AppState::endless_sessions`.
pub struct EndlessSession {
    pub wallet:       String,
    /// The partition this run was opened for (nil = Campaign Endless). Waves are
    /// banked here and nowhere else, whatever a later request claims.
    pub season_id:    uuid::Uuid,
    pub wave:         i32,      // highest wave the SERVER has credited (0 at start)
    /// The wave this session RESUMED at. The min-time-per-wave floor is measured from
    /// here, not from wave 1 — a player resuming at wave 50 has not been playing for
    /// 50 waves this session, and anchoring the floor absolutely would lock them out
    /// for minutes before their first credit.
    pub base_wave:    i32,
    /// Run start, as a WALL-CLOCK time rather than a monotonic Instant, so the
    /// session can be persisted and rehydrated after a restart. The
    /// min-seconds-per-wave floor is measured from here; keeping it absolute
    /// means a deploy cannot reset the floor and let a burst of impossible
    /// clears through.
    pub started_at:   chrono::DateTime<chrono::Utc>,
}

impl EndlessSession {
    /// Seconds since the run opened.
    pub fn elapsed_secs(&self) -> f64 {
        (chrono::Utc::now() - self.started_at).num_milliseconds().max(0) as f64 / 1000.0
    }
}

// ── Unit tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    fn det(atk: i32, def: i32, base: f64, ignore_def: bool, mult: f64) -> i32 {
        calc_damage_det(atk, def, base, ignore_def, mult)
    }

    // ── calc_damage_det tests ─────────────────────────────────────────────────

    #[test]
    fn damage_is_at_least_one() {
        assert!(calc_damage_det(1, 100, 20.0, false, 1.0) >= 1);
    }

    #[test]
    fn special_hits_harder_than_normal() {
        let normal  = calc_damage_det(10, 10, 20.0, false, 1.0);
        let special = calc_damage_det(10, 10, 40.0, false, 1.0);
        assert!(special > normal, "special ({}) should exceed normal ({})", special, normal);
    }

    #[test]
    fn defending_halves_damage() {
        let undefended = calc_damage_det(10, 10, 20.0, false, 1.0);
        let defended   = calc_damage_det(10, 10, 20.0, false, 0.5);
        assert!(defended <= undefended / 2 + 1, "defended ({}) should be ~half of undefended ({})", defended, undefended);
    }

    #[test]
    fn higher_attack_deals_more_damage() {
        let strong = calc_damage_det(25, 5, 20.0, false, 1.0);
        let weak   = calc_damage_det(5, 25, 20.0, false, 1.0);
        assert!(strong > weak);
    }

    #[test]
    fn absorb_results_in_zero_damage() {
        assert_eq!(calc_damage_det(25, 5, 20.0, false, 0.0), 0);
    }

    #[test]
    fn ignore_defense_removes_defense_stat_from_modifier() {
        let with_defense    = calc_damage_det(20, 15, 40.0, false, 1.0);
        let without_defense = calc_damage_det(20, 15, 40.0, true,  1.0);
        assert!(without_defense > with_defense);
    }

    // ── Rank ladder ───────────────────────────────────────────────────────────

    #[test]
    fn rank_next_progression() {
        use crate::models::player::Rank;
        assert_eq!(Rank::Iron.next(),     Some(Rank::Bronze));
        assert_eq!(Rank::Bronze.next(),   Some(Rank::Silver));
        assert_eq!(Rank::Silver.next(),   Some(Rank::Gold));
        assert_eq!(Rank::Platinum.next(), Some(Rank::Emerald));
        assert_eq!(Rank::Emerald.next(),  Some(Rank::Diamond));
        assert_eq!(Rank::Diamond.next(),  None); // top rank → prestige instead
    }

    #[test]
    fn rank_prev_regression() {
        use crate::models::player::Rank;
        assert_eq!(Rank::Diamond.prev(), Some(Rank::Emerald));
        assert_eq!(Rank::Bronze.prev(),  Some(Rank::Iron));
        assert_eq!(Rank::Iron.prev(),    None); // Iron is the floor
    }

    #[test]
    fn rank_g_reward_scales() {
        let bronze  = crate::models::player::Rank::Bronze.g_reward();
        let diamond = crate::models::player::Rank::Diamond.g_reward();
        assert!(diamond > bronze);
    }
}
