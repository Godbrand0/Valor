use actix_web::{web, HttpRequest, HttpResponse};
use chrono::{DateTime, Utc};
use ethers::types::Address;
use serde::Serialize;
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

use crate::AppState;
use crate::handlers::admin::verify_admin_token;

// Top-heavy long-tail prize split, in basis points of the pool, by 1-based rank.
// Sums to 10000 (100%) across the top 20. Winners past the table get nothing;
// unclaimed shares (fewer than 20 winners) simply stay in the pool for next season.
pub(crate) const PAYOUT_BPS: &[u64] = &[
    3000, 1800, 1200, 800, 600, // 1-5  → 74%
    300, 300, 300, 300, 300,    // 6-10 → 15%
    110, 110, 110, 110, 110,    // 11-20 → 11%
    110, 110, 110, 110, 110,
];

/// Whole-G$ prize for each of `n` winners from a `pool_g` pool. Rank i (0-based)
/// gets floor(pool * bps[i] / 10000); ranks beyond the table get 0.
///
/// `custom` is a campaign/season's own split when it has one (e.g. Season 1's flat
/// top 10, which the long-tail default can't express); otherwise the default table
/// applies. Shared by seasons and referral campaigns — both pay a leaderboard the
/// same top-heavy way, so the split logic lives once.
pub(crate) fn payout_split(pool_g: u64, n: usize, custom: Option<&[i32]>) -> Vec<u64> {
    let table: Vec<u64> = match custom {
        Some(bps) if !bps.is_empty() => bps.iter().map(|b| (*b).max(0) as u64).collect(),
        _ => PAYOUT_BPS.to_vec(),
    };
    (0..n)
        .map(|i| table.get(i).map_or(0, |bps| pool_g.saturating_mul(*bps) / 10_000))
        .collect()
}

#[derive(Serialize)]
pub(crate) struct PayoutTier {
    rank_from: usize,
    rank_to: usize,
    amount_g: u64,
}

/// Collapses the whole payout table (not just the current field's size) into rank
/// ranges that pay the same amount — e.g. "1-5 get 60,000 G$ each, 6-10 get 40,000
/// G$ each" — so a season's page can show players the split before they ever play,
/// not just estimate it per leaderboard row that already has an entrant.
pub(crate) fn payout_tiers(pool_g: u64, custom: Option<&[i32]>) -> Vec<PayoutTier> {
    let table_len = custom.map_or(PAYOUT_BPS.len(), |b| b.len());
    let amounts = payout_split(pool_g, table_len, custom);
    let mut tiers: Vec<PayoutTier> = Vec::new();
    for (i, &amount_g) in amounts.iter().enumerate() {
        if amount_g == 0 { continue; }
        let rank = i + 1;
        match tiers.last_mut() {
            Some(last) if last.amount_g == amount_g && last.rank_to + 1 == rank => last.rank_to = rank,
            _ => tiers.push(PayoutTier { rank_from: rank, rank_to: rank, amount_g }),
        }
    }
    tiers
}

#[derive(FromRow)]
struct SeasonMeta {
    id: Uuid,
    name: String,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    prize_pool_g: i64,
    payout_status: String,
    /// Shared layout seed — every player in the season walks the same room chain.
    seed: i64,
    /// This season's own prize split in basis points by rank; None = the default table.
    payout_bps: Option<Vec<i32>>,
    /// When set, only members of this group are eligible for the prize.
    payout_group_id: Option<Uuid>,
    /// When set, a school battle between these groups (see add_season_battle.sql):
    /// the group with the most total waves wins and only its members are paid.
    battle_group_ids: Option<Vec<Uuid>>,
    /// Players a group needs in a battle before it can win.
    battle_min_players: Option<i32>,
    /// Sign-ups each group is asked for before the battle opens.
    battle_min_signups: Option<i32>,
}

#[derive(Serialize, FromRow)]
struct BoardEntry {
    wallet_address: String,
    username: Option<String>,
    best: i32,
}

/// The season ladder, ranked by WAVES COMPLETED.
///
/// Not best-run and not time-played: a player's score is simply how far through the
/// chain they have got. Quitting never costs progress and dying only sends them back
/// to the start of their current wave, so this number is monotonic — which is exactly
/// what makes it a fair single measure of "who got furthest".
///
/// Ties break on who reached that wave FIRST, so no two places can ever share a rank
/// (which matters when each place is a separate cash prize).
async fn season_board(db: &sqlx::PgPool, s: &SeasonMeta, limit: i64) -> Vec<BoardEntry> {
    sqlx::query_as::<_, BoardEntry>(
        "SELECT g.wallet_address, p.username, (g.wave - 1) AS best
         FROM endless_progress g LEFT JOIN players p ON p.wallet_address = g.wallet_address
         WHERE g.season_id = $1 AND g.wave > 1
         ORDER BY g.wave DESC, g.reached_at ASC
         LIMIT $2",
    )
    .bind(s.id).bind(limit)
    .fetch_all(db).await.unwrap_or_default()
}

#[derive(Serialize, FromRow, Clone)]
pub(crate) struct BattleStanding {
    #[serde(skip)]
    group_id: Uuid,
    pub slug: String,
    pub name: String,
    /// Every member's waves completed this season, added up.
    pub score: i64,
    /// Members with at least one wave.
    pub playing: i64,
    /// Members who signed up for this battle.
    pub signups: i64,
    /// Enough members have played for this group to be able to win.
    pub qualified: bool,
}

/// A battle's table, leader first. A tie goes to the group that reached its total
/// first, so there is always exactly one winner.
pub(crate) async fn battle_standings(db: &sqlx::PgPool, season_id: Uuid, group_ids: &[Uuid], min_players: i32) -> Result<Vec<BattleStanding>, sqlx::Error> {
    sqlx::query_as::<_, BattleStanding>(
        "SELECT pg.id AS group_id, pg.slug, pg.name,
                COALESCE(SUM(e.wave - 1), 0)::BIGINT AS score,
                COUNT(e.wallet_address) AS playing,
                COUNT(su.wallet_address) AS signups,
                COUNT(e.wallet_address) >= $3 AS qualified
         FROM player_groups pg
         LEFT JOIN group_members m ON m.group_id = pg.id
         LEFT JOIN endless_progress e
                ON e.wallet_address = m.wallet_address AND e.season_id = $1 AND e.wave > 1
         LEFT JOIN season_signups su
                ON su.wallet_address = m.wallet_address AND su.season_id = $1
         WHERE pg.id = ANY($2)
         GROUP BY pg.id
         ORDER BY score DESC, MAX(e.reached_at) ASC NULLS LAST, pg.created_at",
    )
    .bind(season_id).bind(group_ids).bind(min_players as i64)
    .fetch_all(db).await
}

/// The ranking the PRIZE is paid from. Same score and tie-break as `season_board`, but
/// when the season has a payout group, only that group's members are ranked, so rank 1
/// is the best member and the split runs down the members, not the overall field.
///
/// In a battle the group is the current leader, so the payout set is only final once
/// the season has closed. A failed standings query pays nobody rather than the wrong
/// school: the first payout run freezes the winners.
async fn payout_board(db: &sqlx::PgPool, s: &SeasonMeta, limit: i64) -> Vec<BoardEntry> {
    let group_id = match s.battle_group_ids.as_deref() {
        Some(ids) if !ids.is_empty() => {
            match battle_standings(db, s.id, ids, s.battle_min_players.unwrap_or(0)).await {
                // Highest score among the groups with enough players.
                Ok(t) => match t.iter().find(|g| g.qualified && g.score > 0) {
                    Some(w) => w.group_id,
                    None => return Vec::new(),
                },
                Err(e) => {
                    tracing::error!("battle standings failed for season {}: {}", s.id, e);
                    return Vec::new();
                }
            }
        }
        _ => match s.payout_group_id {
            Some(id) => id,
            None => return season_board(db, s, limit).await,
        },
    };
    sqlx::query_as::<_, BoardEntry>(
        "SELECT g.wallet_address, p.username, (g.wave - 1) AS best
         FROM endless_progress g
         JOIN group_members m ON m.wallet_address = g.wallet_address AND m.group_id = $3
         LEFT JOIN players p ON p.wallet_address = g.wallet_address
         WHERE g.season_id = $1 AND g.wave > 1
         ORDER BY g.wave DESC, g.reached_at ASC
         LIMIT $2",
    )
    .bind(s.id).bind(limit).bind(group_id)
    .fetch_all(db).await.unwrap_or_default()
}

#[derive(serde::Deserialize)]
pub struct SignupRequest {
    pub wallet: String,
}

// ── POST /seasons/:id/signup ───────────────────────────────────────────────────
// Player-authed "I'm in" for a school battle, open from the moment the battle is set
// until it closes. Verified players with a fighter only, so a school cannot pad its
// count with accounts that could never play.
pub async fn signup(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<Uuid>,
    body: web::Json<SignupRequest>,
) -> HttpResponse {
    if !crate::utils::is_valid_wallet(&body.wallet) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    }
    let wallet = crate::utils::normalize_wallet(&body.wallet);
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let season_id = path.into_inner();

    let row: Result<Option<(bool, bool, bool)>, sqlx::Error> = sqlx::query_as(
        "SELECT s.ends_at IS NULL OR s.ends_at > now(),
                EXISTS (SELECT 1 FROM group_members m
                        WHERE m.wallet_address = $2 AND m.group_id = ANY(s.battle_group_ids)),
                EXISTS (SELECT 1 FROM players p WHERE p.wallet_address = $2)
         FROM seasons s WHERE s.id = $1 AND s.battle_group_ids IS NOT NULL",
    )
    .bind(season_id).bind(&wallet)
    .fetch_optional(&state.db).await;
    let (open, in_school, has_fighter) = match row {
        Ok(Some(r)) => r,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "That battle does not exist"})),
        Err(e) => {
            tracing::error!("signup check failed: {}", e);
            return HttpResponse::InternalServerError().json(json!({"error": "Database error"}));
        }
    };
    if !open {
        return HttpResponse::Conflict().json(json!({"error": "This battle has closed"}));
    }
    if !in_school {
        return HttpResponse::Forbidden().json(json!({"error": "Join one of the competing schools first", "needs_group": true}));
    }
    if !has_fighter {
        return HttpResponse::Forbidden().json(json!({"error": "Create your fighter first"}));
    }
    if let Some(resp) = crate::handlers::identity::refuse_if_unverified(&wallet).await { return resp; }

    match record_signup(&state.db, season_id, &wallet).await {
        Ok(_) => HttpResponse::Ok().json(json!({"ok": true})),
        Err(e) => {
            tracing::error!("signup failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

pub(crate) async fn record_signup(db: &sqlx::PgPool, season_id: Uuid, wallet: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO season_signups (season_id, wallet_address) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(season_id).bind(wallet)
        .execute(db).await
        .map(|_| ())
}

// ── GET /seasons/:id/signup/:wallet ────────────────────────────────────────────
pub async fn signup_status(state: web::Data<AppState>, path: web::Path<(Uuid, String)>) -> HttpResponse {
    let (season_id, wallet) = path.into_inner();
    let signed_up: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM season_signups WHERE season_id = $1 AND wallet_address = $2)",
    )
    .bind(season_id).bind(crate::utils::normalize_wallet(&wallet))
    .fetch_one(&state.db).await.unwrap_or(false);
    HttpResponse::Ok().json(json!({"signed_up": signed_up}))
}

// ── GET /seasons/current ───────────────────────────────────────────────────────
// Public: the live season — its prize pool, the leaderboard within its window, and
// the estimated payout each rank would earn if the season closed now. This is what
// makes the competition legible ("play the Gauntlet, here's what's on the line").
/// GET /seasons/programs — every season and referral campaign, by id, name and
/// window. Public and read-only: the same names and windows players already see.
/// The analytics feed needs the ids because a prize payout's on-chain reference is
/// derived from its season or campaign id (`season_payout:{id}:{wallet}:{i}`,
/// `referral_campaign_payout:{id}:{wallet}:{i}`), and that is the only way to tell
/// a prize apart from a gameplay reward on-chain.
pub async fn programs(state: web::Data<AppState>) -> HttpResponse {
    type Row = (Uuid, String, chrono::DateTime<chrono::Utc>, Option<chrono::DateTime<chrono::Utc>>, String);
    let seasons: Vec<Row> = sqlx::query_as(
        "SELECT id, name, starts_at, ends_at, payout_status FROM seasons ORDER BY starts_at",
    ).fetch_all(&state.db).await.unwrap_or_default();
    let campaigns: Vec<(Uuid, String, chrono::DateTime<chrono::Utc>, chrono::DateTime<chrono::Utc>, String)> = sqlx::query_as(
        "SELECT id, name, starts_at, ends_at, payout_status FROM referral_campaigns ORDER BY starts_at",
    ).fetch_all(&state.db).await.unwrap_or_default();
    let row = |id: Uuid, name: String, s: chrono::DateTime<chrono::Utc>, e: Option<chrono::DateTime<chrono::Utc>>, st: String| json!({
        "id": id, "name": name, "starts_at": s.to_rfc3339(), "ends_at": e.map(|t| t.to_rfc3339()), "payout_status": st,
    });
    HttpResponse::Ok().json(json!({
        "seasons": seasons.into_iter().map(|(i, n, s, e, st)| row(i, n, s, e, st)).collect::<Vec<_>>(),
        "referral_campaigns": campaigns.into_iter().map(|(i, n, s, e, st)| row(i, n, s, Some(e), st)).collect::<Vec<_>>(),
    }))
}

pub async fn current(state: web::Data<AppState>) -> HttpResponse {
    // Prefer a season that is live RIGHT NOW (a season carries a scheduled window, so
    // "live" is a time comparison, not just an open-ended ends_at). Otherwise show the
    // most recent one, so a finished season keeps displaying its final board.
    let season: Option<SeasonMeta> = sqlx::query_as::<_, SeasonMeta>(
        "SELECT id, name, starts_at, ends_at, prize_pool_g, payout_status, seed, payout_bps, payout_group_id, battle_group_ids,
                battle_min_players, battle_min_signups
         FROM seasons
         ORDER BY (starts_at <= now() AND (ends_at IS NULL OR ends_at >= now())) DESC,
                  starts_at DESC
         LIMIT 1",
    )
    .fetch_optional(&state.db).await.ok().flatten();

    let Some(season) = season else {
        return HttpResponse::Ok().json(json!({ "season": null }));
    };

    // Show the WHOLE field, not a page of it. With 28 entrants a limit of 25 quietly
    // hid three players who had earned their place — and a player who cannot see
    // themselves on the board has no way to tell a ranking from a recording fault.
    // Payout is capped separately by the split table, so this only affects display.
    let board = season_board(&state.db, &season, 500).await;
    // Everyone is ranked and shown, but the prize estimate follows who is actually
    // PAID. With a payout group that is the members' own ranking, so a non-member
    // (or a member's overall rank) never advertises a prize it will not receive.
    let est_by_wallet: std::collections::HashMap<String, u64> = if season.payout_group_id.is_some() || season.battle_group_ids.is_some() {
        let paid = payout_board(&state.db, &season, 500).await;
        let split = payout_split(season.prize_pool_g.max(0) as u64, paid.len(), season.payout_bps.as_deref());
        paid.iter().enumerate().map(|(i, e)| (e.wallet_address.clone(), split.get(i).copied().unwrap_or(0))).collect()
    } else {
        let split = payout_split(season.prize_pool_g.max(0) as u64, board.len(), season.payout_bps.as_deref());
        board.iter().enumerate().map(|(i, e)| (e.wallet_address.clone(), split.get(i).copied().unwrap_or(0))).collect()
    };
    let entries: Vec<_> = board.iter().enumerate().map(|(i, e)| json!({
        "rank": i + 1,
        "wallet_address": e.wallet_address,
        "username": e.username,
        "best": e.best,
        "est_payout_g": est_by_wallet.get(&e.wallet_address).copied().unwrap_or(0),
    })).collect();

    let payout_group: Option<(String, String)> = match season.payout_group_id {
        Some(id) => sqlx::query_as("SELECT slug, name FROM player_groups WHERE id = $1")
            .bind(id).fetch_optional(&state.db).await.ok().flatten(),
        None => None,
    };

    let battle = match season.battle_group_ids.as_deref() {
        Some(ids) if !ids.is_empty() => battle_standings(&state.db, season.id, ids, season.battle_min_players.unwrap_or(0)).await.ok(),
        _ => None,
    };

    let now = Utc::now();
    let started = season.starts_at <= now;
    let ended = season.ends_at.map(|e| e < now).unwrap_or(false);

    HttpResponse::Ok().json(json!({
        "season": {
            "id": season.id,
            "name": season.name,
            "starts_at": season.starts_at.to_rfc3339(),
            "ends_at": season.ends_at.map(|d| d.to_rfc3339()),
            // Live now — the flag the Seasonal Campaign entry unlocks on.
            "active": started && !ended,
            // Scheduled but not open yet, so the UI can count down to it.
            "upcoming": !started,
            "ended": ended,
            "seed": season.seed,
            "prize_pool_g": season.prize_pool_g,
            "payout_tiers": payout_tiers(season.prize_pool_g.max(0) as u64, season.payout_bps.as_deref()),
            "payout_status": season.payout_status,
            // Set when the prize is paid to one group's members only.
            "payout_group": payout_group.map(|(slug, name)| json!({"slug": slug, "name": name})),
            // Set for a school battle: the competing groups, leader first.
            "battle": battle.map(|groups| json!({
                "groups": groups,
                "min_players": season.battle_min_players.unwrap_or(0),
                "min_signups": season.battle_min_signups.unwrap_or(0),
            })),
        },
        "leaderboard": entries,
    }))
}

// ── POST /admin/seasons/:id/fund ───────────────────────────────────────────────
// Admin: set a season's G$ prize pool and, optionally, its split. (Funding the
// on-chain RewardPool balance is separate — this just records how much of it
// this season pays out, and how.)
#[derive(serde::Deserialize)]
pub struct FundRequest {
    pub prize_pool_g: i64,
    /// Per-rank split in basis points, same shape as season creation. Omit to
    /// leave whatever split the season already has (its own custom table, or
    /// the default top-20 one) untouched — this only exists so a season that
    /// was created without the right split (or needs a different one) can get
    /// one later without recreating it.
    #[serde(default)]
    pub payout_bps: Option<Vec<i32>>,
}

pub async fn fund(req: HttpRequest, state: web::Data<AppState>, path: web::Path<Uuid>, body: web::Json<FundRequest>) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) { return resp; }
    if body.prize_pool_g < 0 {
        return HttpResponse::BadRequest().json(json!({"error": "Prize pool must be ≥ 0"}));
    }
    let row = sqlx::query(
        "UPDATE seasons SET prize_pool_g = $1, payout_bps = COALESCE($2, payout_bps) WHERE id = $3",
    )
    .bind(body.prize_pool_g).bind(body.payout_bps.as_deref()).bind(path.into_inner())
    .execute(&state.db).await;
    match row {
        Ok(r) if r.rows_affected() == 1 => HttpResponse::Ok().json(json!({"ok": true, "prize_pool_g": body.prize_pool_g})),
        Ok(_) => HttpResponse::NotFound().json(json!({"error": "Season not found"})),
        Err(e) => { tracing::error!("season fund failed: {}", e); HttpResponse::InternalServerError().json(json!({"error": "Database error"})) }
    }
}

/// ValorRewardPool.MAX_REWARD, the most one distributeReward can carry.
const CHUNK_G: u64 = 10_000;

fn season_chunk_ref(season_id: Uuid, wallet: &str, i: usize) -> [u8; 32] {
    ethers::utils::keccak256(format!("season_payout:{}:{}:{}", season_id, wallet, i).as_bytes())
}

/// G$ of `amount` that has ALREADY landed on-chain for this winner. Chunks are sent in
/// order, so the count stops at the first one whose reference is unused.
async fn sent_g(chain: &crate::services::chain::ChainWriter, season_id: Uuid, wallet: &str, amount: u64) -> u64 {
    let (mut left, mut sent, mut i) = (amount, 0u64, 0usize);
    while left > 0 {
        let take = left.min(CHUNK_G);
        if chain.reward_ref_used(season_chunk_ref(season_id, wallet, i)).await.unwrap_or(false) {
            sent += take;
        } else {
            break;
        }
        left -= take;
        i += 1;
    }
    sent
}

/// The amount each UNPAID committed winner should receive under the season's CURRENT
/// pool and split. Winners (who and which rank) freeze on the first payout run, but the
/// money follows the split the admin has set, so changing it before the rest is paid
/// takes effect. A row is left alone when it is already paid, when its prize has been
/// delivered in full, or when the new amount is below what has already been sent (that
/// would mean paying someone more than the new split, and money cannot be taken back).
/// Returns (wallet, old_amount, new_amount, sent) per unpaid row.
async fn resync_targets(
    chain: Option<&crate::services::chain::ChainWriter>,
    season: &SeasonMeta,
    rows: &[(String, i32, i64, String)], // wallet, rank, amount, status
) -> Vec<(String, i64, i64, u64)> {
    let split = payout_split(season.prize_pool_g.max(0) as u64, rows.len(), season.payout_bps.as_deref());
    let mut out = Vec::new();
    for (wallet, rank, old, status) in rows {
        if status == "paid" { continue; }
        let sent = match chain { Some(c) => sent_g(c, season.id, wallet, (*old).max(0) as u64).await, None => 0 };
        let target = split.get((*rank - 1).max(0) as usize).copied().unwrap_or(0) as i64;
        let keep = sent >= (*old).max(0) as u64 || target < sent as i64 || target == 0;
        out.push((wallet.clone(), *old, if keep { *old } else { target }, sent));
    }
    out
}

// ── GET /admin/seasons/:id/payout-preview ──────────────────────────────────────
// Admin, READ-ONLY. Exactly who would be paid, how much, and whether the money and
// gas are actually there — so the payout is a confirmation, not a leap of faith.
//
// Deliberately runs the SAME board + split the payout runs, rather than
// reimplementing "who wins" for display. A preview that can disagree with the
// transfer it is previewing is worse than no preview.
//
// Once a payout has started, this reports the REAL rows (with their status and tx
// hashes) instead of a fresh computation, so a resumed payout shows what is left.
pub async fn payout_preview(req: HttpRequest, state: web::Data<AppState>, path: web::Path<Uuid>) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) { return resp; }
    let season_id = path.into_inner();

    let season: Option<SeasonMeta> = sqlx::query_as::<_, SeasonMeta>(
        "SELECT id, name, starts_at, ends_at, prize_pool_g, payout_status, seed, payout_bps, payout_group_id, battle_group_ids, battle_min_players, battle_min_signups FROM seasons WHERE id = $1",
    )
    .bind(season_id).fetch_optional(&state.db).await.ok().flatten();
    let Some(season) = season else {
        return HttpResponse::NotFound().json(json!({"error": "Season not found"}));
    };

    // Committed rows win over a recomputed board: after the first run these carry
    // the truth, including anything that failed part-way.
    let committed: Vec<(String, Option<String>, i32, i32, i64, String, Option<String>)> = sqlx::query_as(
        "SELECT sp.wallet_address, p.username, sp.rank, sp.waves, sp.amount_g, sp.status, sp.tx_hash
         FROM season_payouts sp LEFT JOIN players p ON p.wallet_address = sp.wallet_address
         WHERE sp.season_id = $1 ORDER BY sp.rank ASC",
    )
    .bind(season_id).fetch_all(&state.db).await.unwrap_or_default();

    // Unpaid committed rows are shown at the amount the payout will actually send: the
    // current split, less what has already landed on-chain.
    let rows_for_sync: Vec<(String, i32, i64, String)> =
        committed.iter().map(|(w, _, r, _, a, st, _)| (w.clone(), *r, *a, st.clone())).collect();
    let targets = resync_targets(state.chain.as_ref(), &season, &rows_for_sync).await;

    let winners: Vec<serde_json::Value> = if committed.is_empty() {
        let board = payout_board(&state.db, &season, PAYOUT_BPS.len() as i64).await;
        let split = payout_split(season.prize_pool_g.max(0) as u64, board.len(), season.payout_bps.as_deref());
        board.iter().enumerate()
            .filter_map(|(i, e)| {
                let amount = split.get(i).copied().unwrap_or(0);
                // Mirrors the payout's own "no dust rows" skip, so the count matches.
                if amount == 0 { return None; }
                Some(json!({
                    "rank": i + 1, "wallet_address": e.wallet_address, "username": e.username,
                    "waves": e.best, "amount_g": amount, "status": "pending", "tx_hash": null,
                }))
            })
            .collect()
    } else {
        committed.iter().map(|(w, u, r, waves, amt, st, tx)| {
            let t = targets.iter().find(|t| &t.0 == w);
            json!({
                "rank": r, "wallet_address": w, "username": u,
                "waves": waves, "amount_g": t.map(|t| t.2).unwrap_or(*amt), "status": st, "tx_hash": tx,
                "sent_g": t.map(|t| t.3).unwrap_or(0),
            })
        }).collect()
    };

    let total_g: i64 = winners.iter().filter_map(|w| w["amount_g"].as_i64()).sum();
    // What is LEFT to send: unpaid prizes less the chunks that already landed.
    let unpaid_g: i64 = winners.iter()
        .filter(|w| w["status"].as_str() != Some("paid"))
        .map(|w| (w["amount_g"].as_i64().unwrap_or(0) - w["sent_g"].as_i64().unwrap_or(0)).max(0))
        .sum();

    // ValorRewardPool.MAX_REWARD caps one distributeReward at 10,000 G$, so each
    // prize goes out in chunks. Surfacing the count sets the right expectation:
    // this is a long run of transactions, not a single click that returns at once.
    const MAX_CHUNK_G: i64 = 10_000;
    let tx_count: i64 = winners.iter()
        .filter(|w| w["status"].as_str() != Some("paid"))
        .map(|w| (w["amount_g"].as_i64().unwrap_or(0) - w["sent_g"].as_i64().unwrap_or(0)).max(0))
        .map(|a| (a + MAX_CHUNK_G - 1) / MAX_CHUNK_G)
        .sum();

    // Can it actually complete? Money and gas are the two ways this fails half-way.
    let relay_address = state.chain.as_ref().map(|c| format!("{:?}", c.relay_address()));
    let (pool_balance_g, pool_address, relay_celo) = match state.chain.as_ref() {
        Some(chain) => {
            let addr = chain.reward_pool_address();
            let bal = match addr {
                Some(a) => chain.g_balance(a).await.ok().map(|b| (b / ethers::types::U256::exp10(18)).as_u64() as i64),
                None => None,
            };
            let celo = chain.celo_balance(chain.relay_address()).await.ok()
                .map(|c| c.as_u128() as f64 / 1e18);
            (bal, addr.map(|a| format!("{:?}", a)), celo)
        }
        None => (None, None, None),
    };

    let now = Utc::now();
    let closed = season.ends_at.map(|e| e <= now).unwrap_or(false);

    HttpResponse::Ok().json(json!({
        "season": {
            "id": season.id, "name": season.name,
            "ends_at": season.ends_at.map(|d| d.to_rfc3339()),
            "prize_pool_g": season.prize_pool_g,
            "payout_status": season.payout_status,
            "closed": closed,
        },
        "winners": winners,
        "winner_count": winners.len(),
        "total_g": total_g,
        "unpaid_g": unpaid_g,
        "tx_count": tx_count,
        "pool_address": pool_address,
        "pool_balance_g": pool_balance_g,
        // The two preconditions, pre-checked so the UI can say WHY it is blocked.
        "funded": pool_balance_g.map(|b| b >= unpaid_g).unwrap_or(false),
        "relay_celo": relay_celo,
        "relay_address": relay_address,
        "can_pay": closed && pool_balance_g.map(|b| b >= unpaid_g).unwrap_or(false) && unpaid_g > 0,
    }))
}

// ── POST /admin/seasons/:id/payout ─────────────────────────────────────────────
// Admin, MONEY-TOUCHING. Computes the top runs in a CLOSED season, writes the payout
// ledger (idempotent), and distributes G$ on-chain via the RewardPool. Safe to re-run:
// winners are computed once (PK), and each transfer is guarded by the on-chain ref so
// re-running only re-attempts rows that haven't paid yet (a built-in reconcile).
pub async fn payout(req: HttpRequest, state: web::Data<AppState>, path: web::Path<Uuid>) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) { return resp; }
    let season_id = path.into_inner();

    let season: Option<SeasonMeta> = sqlx::query_as::<_, SeasonMeta>(
        "SELECT id, name, starts_at, ends_at, prize_pool_g, payout_status, seed, payout_bps, payout_group_id, battle_group_ids, battle_min_players, battle_min_signups FROM seasons WHERE id = $1",
    )
    .bind(season_id).fetch_optional(&state.db).await.ok().flatten();
    let Some(season) = season else {
        return HttpResponse::NotFound().json(json!({"error": "Season not found"}));
    };
    // The season must be OVER, not merely scheduled to end. Checking only that
    // ends_at exists let a payout run mid-season, and that is not a recoverable
    // mistake: the winners are frozen on the first run (see the `already == 0`
    // guard below) and every chunk burns a one-shot on-chain reference, so a
    // player who climbed after the early payout could never be paid the
    // difference. Refuse until the clock has actually passed.
    let Some(ends_at) = season.ends_at else {
        return HttpResponse::BadRequest().json(json!({"error": "End the season before paying it out"}));
    };
    if ends_at > Utc::now() {
        return HttpResponse::BadRequest().json(json!({
            "error": "Season is still running — it closes at its scheduled time",
            "ends_at": ends_at.to_rfc3339(),
        }));
    }
    let Some(chain) = state.chain.as_ref().cloned() else {
        return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"}));
    };

    // Compute winners exactly once — the PK makes the INSERT a no-op on re-run.
    let already: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM season_payouts WHERE season_id = $1")
        .bind(season_id).fetch_one(&state.db).await.unwrap_or(0);
    if already == 0 {
        let board = payout_board(&state.db, &season, PAYOUT_BPS.len() as i64).await;
        // A battle nobody won must not fall through to "nothing left unpaid" and be
        // stamped as paid.
        if board.is_empty() && season.battle_group_ids.is_some() {
            return HttpResponse::Conflict().json(json!({"error": format!(
                "No school has {} players, so there is nothing to pay.", season.battle_min_players.unwrap_or(0)
            )}));
        }
        let split = payout_split(season.prize_pool_g.max(0) as u64, board.len(), season.payout_bps.as_deref());
        for (i, e) in board.iter().enumerate() {
            let amount = split.get(i).copied().unwrap_or(0);
            if amount == 0 { continue; } // no dust rows
            let _ = sqlx::query(
                "INSERT INTO season_payouts (season_id, wallet_address, rank, waves, amount_g)
                 VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
            )
            .bind(season_id).bind(&e.wallet_address).bind((i + 1) as i32).bind(e.best).bind(amount as i64)
            .execute(&state.db).await;
        }
    }

    // Winners are frozen, the money is not: bring every unpaid row to the season's
    // current pool and split before sending (see resync_targets for what is left alone).
    if already > 0 {
        let all_rows: Vec<(String, i32, i64, String)> = sqlx::query_as(
            "SELECT wallet_address, rank, amount_g, status FROM season_payouts WHERE season_id = $1 ORDER BY rank ASC",
        )
        .bind(season_id).fetch_all(&state.db).await.unwrap_or_default();
        for (wallet, old, new, _sent) in resync_targets(Some(&chain), &season, &all_rows).await {
            if new != old {
                tracing::info!("season {} payout: {} amount {} -> {} G$ (split changed)", season.name, wallet, old, new);
                let _ = sqlx::query("UPDATE season_payouts SET amount_g = $3 WHERE season_id = $1 AND wallet_address = $2 AND status <> 'paid'")
                    .bind(season_id).bind(&wallet).bind(new).execute(&state.db).await;
            }
        }
    }

    // (Re)attempt every not-yet-paid payout on-chain.
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT wallet_address, amount_g FROM season_payouts WHERE season_id = $1 AND status <> 'paid' ORDER BY rank ASC",
    )
    .bind(season_id).fetch_all(&state.db).await.unwrap_or_default();

    let attempted = rows.len();
    let mut paid = 0u32;
    for (wallet, amount) in rows {
        if settle_season_payout(&state.db, &chain, season_id, &wallet, amount.max(0) as u64, None).await {
            paid += 1;
        }
    }

    // Season is fully paid once nothing is left unpaid.
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM season_payouts WHERE season_id = $1 AND status <> 'paid'")
        .bind(season_id).fetch_one(&state.db).await.unwrap_or(1);
    if remaining == 0 {
        let _ = sqlx::query("UPDATE seasons SET payout_status = 'paid' WHERE id = $1").bind(season_id).execute(&state.db).await;
    }

    tracing::info!("season {} payout: {}/{} settled, {} still unpaid", season.name, paid, attempted, remaining);
    HttpResponse::Ok().json(json!({
        "ok": true, "attempted": attempted, "paid": paid,
        "still_unpaid": remaining, "season_paid": remaining == 0,
    }))
}

/// Distribute one season prize on-chain + reconcile the row/ledger. Mirrors the
/// first-clear bounty settle: an on-chain `ref` keyed to (season, wallet) makes every
/// re-attempt idempotent, and an already-used ref reconciles to paid without gas.
pub(crate) async fn settle_season_payout(
    db: &sqlx::PgPool,
    chain: &crate::services::chain::ChainWriter,
    season_id: Uuid,
    wallet: &str,
    amount: u64,
    landed_tx: Option<String>,
) -> bool {
    let Ok(addr) = wallet.parse::<Address>() else { return false; };

    // ValorRewardPool.MAX_REWARD caps a SINGLE distributeReward at 10,000 G$ and
    // reverts anything larger, so a season prize (Season 1 pays ~85,500 G$ a head)
    // has to go out as a series of transfers. Each chunk carries its OWN on-chain
    // reference, which is what makes the whole payout resumable: re-running after a
    // partial failure skips the chunks that already landed and retries only the rest.
    const MAX_CHUNK_G: u64 = 10_000; // mirrors ValorRewardPool.MAX_REWARD

    let mut chunks: Vec<u64> = Vec::new();
    let mut left = amount;
    while left > 0 {
        let take = left.min(MAX_CHUNK_G);
        chunks.push(take);
        left -= take;
    }


    // Player-sent path: each unpaid chunk becomes a signed claim the winner's own
    // wallet sends (services/outbox.rs); the relay sends it after a day if they
    // haven't. While any chunk is still waiting, the prize isn't paid yet; once the
    // last lands, the outbox calls back in here and the loop below reconciles it.
    if chain.signed_records_live() {
        let mut waiting = false;
        for (i, chunk) in chunks.iter().enumerate() {
            let reference = ethers::utils::keccak256(format!("season_payout:{}:{}:{}", season_id, wallet, i).as_bytes());
            if chain.reward_ref_used(reference).await.unwrap_or(false) { continue; }
            match chain.sign_reward(false, addr, *chunk, reference) {
                Some(tx) => {
                    crate::services::outbox::issue_after(db, &tx, wallet,
                        serde_json::json!({"source": "season", "season_id": season_id.to_string(), "amount": chunk, "total": amount, "chunk": i}),
                        crate::services::outbox::PRIZE_GRACE_SECS).await;
                    waiting = true;
                }
                None => { waiting = false; break; } // pool missing / blocked: use the relay path below
            }
        }
        if waiting { return false; }
    }

    let mut last_hash: Option<String> = None;
    let mut all_ok = true;
    for (i, chunk) in chunks.iter().enumerate() {
        let reference = ethers::utils::keccak256(
            format!("season_payout:{}:{}:{}", season_id, wallet, i).as_bytes(),
        );
        let already = chain.reward_ref_used(reference).await.unwrap_or(false);
        // Some(hash) = paid by THIS settle; None = landed in an earlier tx we no longer know.
        let result = if already {
            Ok(Some(landed_tx.clone()))
        } else {
            chain.distribute_reward(addr, *chunk, reference).await.map(|r| r.map(Some))
        };
        match result {
            Ok(Some(h)) => { if h.is_some() { last_hash = h; } }
            Ok(None) | Err(_) => {
                tracing::error!(
                    "season payout chunk {}/{} FAILED for {} ({} G$) — re-run the payout to resume",
                    i + 1, chunks.len(), wallet, chunk,
                );
                all_ok = false;
                break; // stop on the first failure; the rest stay unpaid and retryable
            }
        }
    }

    // Only a fully-delivered prize counts as paid. A partial one stays 'failed' so
    // re-running the payout picks it back up where it stopped.
    let result: Result<Option<Option<String>>, ()> = if all_ok { Ok(Some(last_hash)) } else { Ok(None) };

    match result {
        Ok(Some(tx_hash)) => {
            let _ = sqlx::query("UPDATE season_payouts SET status = 'paid', tx_hash = COALESCE($3, tx_hash) WHERE season_id = $1 AND wallet_address = $2")
                .bind(season_id).bind(wallet).bind(&tx_hash).execute(db).await;
            let credited_locally = sqlx::query("UPDATE players SET g_earned_lifetime = g_earned_lifetime + $1 WHERE wallet_address = $2")
                .bind(amount as i64).bind(wallet).execute(db).await;
            // Paid on-chain already; a failed local credit means our ledger under-reports
            // real money, so never swallow it.
            crate::handlers::battles::log_write_failure("season g_earned_lifetime credit", wallet, &credited_locally);
            crate::handlers::ledger::insert_ledger_entry(
                db, wallet, "season_reward", rust_decimal::Decimal::from(amount), tx_hash.as_deref(), None,
                crate::services::chain_id::ChainId::Celo,
            ).await;
            tracing::info!("season payout paid: {} +{} G$ in {} tx", wallet, amount, chunks.len());
            true
        }
        Ok(None) | Err(_) => {
            let _ = sqlx::query("UPDATE season_payouts SET status = 'failed' WHERE season_id = $1 AND wallet_address = $2")
                .bind(season_id).bind(wallet).execute(db).await;
            false
        }
    }
}

/// Once no prize of the season is left unpaid, mark the season paid. Called when a
/// player's own prize claim lands (services/outbox.rs).
pub(crate) async fn mark_season_paid_if_done(db: &sqlx::PgPool, season_id: Uuid) {
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM season_payouts WHERE season_id = $1 AND status <> 'paid'")
        .bind(season_id).fetch_one(db).await.unwrap_or(1);
    if remaining == 0 {
        let _ = sqlx::query("UPDATE seasons SET payout_status = 'paid' WHERE id = $1").bind(season_id).execute(db).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_is_top_heavy_and_within_pool() {
        let s = payout_split(1000, 20, None);
        assert_eq!(s[0], 300); // 30%
        assert_eq!(s[1], 180); // 18%
        assert!(s[0] > s[1] && s[1] > s[2]);           // strictly top-heavy
        assert!(s.iter().sum::<u64>() <= 1000);         // never over-pays
        assert_eq!(s.iter().sum::<u64>(), 1000);        // full pool across 20
    }

    #[test]
    fn fewer_winners_leave_the_rest_in_pool() {
        let s = payout_split(1000, 3, None);
        assert_eq!(s, vec![300, 180, 120]);
        assert!(s.iter().sum::<u64>() < 1000); // unclaimed stays in pool
    }

    #[test]
    fn empty_and_zero_are_safe() {
        assert!(payout_split(1000, 0, None).is_empty());
        assert_eq!(payout_split(0, 5, None), vec![0, 0, 0, 0, 0]);
    }

    #[test]
    fn winners_past_the_table_get_nothing() {
        let s = payout_split(1_000_000, 25, None);
        assert_eq!(s.len(), 25);
        assert_eq!(s[20], 0); // rank 21 → beyond the 20-deep table
    }
}
