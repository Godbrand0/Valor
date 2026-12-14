//! B4 — staked async score-duels on Celo.
//!
//! Two players stake the same amount, both play the SAME seeded run separately, and
//! the higher server-validated score takes the pot minus a house cut. There is no
//! live netcode here on purpose: with no shared real-time simulation there is
//! nothing to desync, and the only thing a client reports is a score the server
//! range-checks against elapsed time it measured itself.
//!
//! WHERE THE MONEY SITS
//! --------------------
//!   stake   player -> ValorRewardPool  via `transfer_g_for`
//!   payout  ValorRewardPool -> winner  via `distribute_reward`
//!
//! Stakes sit in the reward pool, which the operator controls. That is fine for a
//! side mode on a chain whose main business is paying out UBI-funded rewards, and
//! it reuses rails that were already proven.

use actix_web::{web, HttpRequest, HttpResponse};
use chrono::{DateTime, Utc};
use ethers::types::{Address, U256};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::utils::{display_name, is_valid_wallet, normalize_wallet};
use crate::services::push::notify;
use crate::handlers::admin::verify_admin_token;
use crate::AppState;

/// House cut in BASIS POINTS (1 bp = 0.01%), taken out of the pot and left in the
/// Valor RewardPool. Basis points rather than a percent because the rate is 0.5%,
/// which is not expressible as an integer percent — storing it as `0` or rounding
/// to 1% would silently change what players are charged.
///
/// This is the sink that keeps duels from being a pure wash: two stakes come in,
/// slightly less than two go out, and the remainder stays in the pool.
const HOUSE_CUT_BPS: u64 = 50; // 0.5%

/// The agreed stake amounts. A duel is only fair if both sides put up the SAME
/// amount, so rather than let a challenger name any number, stakes come from one
/// fixed ladder that both players see. The acceptor is then agreeing to a figure
/// from a list they already know, not to whatever the challenger typed.
///
/// Enforced here rather than only in the UI: the client is not the place to decide
/// how much real money a request is allowed to move.
const STAKE_TIERS: [i64; 6] = [100, 500, 1_000, 5_000, 25_000, 50_000];

/// The ladder. Everything downstream reads this rather than the array directly, so
/// a second ladder later does not mean hunting for hardcoded tiers.
fn stake_tiers() -> &'static [i64] {
    &STAKE_TIERS
}

/// Floor and ceiling, derived from the ladder so they cannot drift apart from it.
/// The floor keeps dust duels from spamming the chain (every duel costs two escrow
/// txs plus a payout tx in native gas); the ceiling bounds what one bad run can cost.
const MIN_STAKE_G: i64 = STAKE_TIERS[0];
const MAX_STAKE_G: i64 = STAKE_TIERS[STAKE_TIERS.len() - 1];

/// `wave_race` is the original async score-duel (add_duels.sql): both players run
/// the same seeded solo Endless session independently and submit a score.
///
/// `face_off` is the real-time head-to-head arena: both players connect to the
/// same live match over `/ws/arena` and shoot each other; the server referees the
/// fight directly, so it never uses `challenger_run_token`/`opponent_run_token`/
/// `challenger_score`/`opponent_score` at all — those stay NULL for its rows.
/// Resolution comes from `resolve_live_duel` once the arena server decides a
/// winner, not from `submit_duel_score`.
const VALID_MODES: [&str; 2] = ["wave_race", "face_off"];

/// A friendly match: nothing staked, nothing paid, no rating, and XP that can
/// never earn the G$ rank-up bonus (see `services::arena_server`). Lets friends
/// and new players fight for real without putting money down. With no stake
/// permit to prove who is asking, creating, accepting or cancelling one needs
/// the player's session token instead.
pub const FREE_STAKE_G: i64 = 0;

pub fn is_free(stake_g: i64) -> bool {
    stake_g == FREE_STAKE_G
}

/// Where a notification about this duel should take the player: straight to it.
fn duel_link(mode: &str, id: Uuid) -> String {
    if mode == "face_off" { format!("/faceoff?duel={id}") } else { format!("/duels?duel={id}") }
}

/// "a free Face-Off", "a 500 G$ duel" — for notifications.
fn duel_phrase(mode: &str, stake_g: i64) -> String {
    let what = if mode == "face_off" { "Face-Off" } else { "duel" };
    if is_free(stake_g) { format!("a free {what}") } else { format!("a {stake_g} G$ {what}") }
}

fn default_mode() -> String {
    "wave_race".to_string()
}

/// Anti-cheat anchor, mirroring the Gauntlet's: a score cannot exceed what the
/// server-measured elapsed time can physically support. A client never supplies
/// its own duration — we measure from the token we issued.
const MAX_SCORE_PER_SEC: f64 = 400.0;
const MIN_RUN_SECS: f64 = 10.0;
/// Open duels one player may have at once.
const MAX_OPEN_DUELS: i64 = 5;
/// Times each side may restart a wave-race run it left unfinished. Each restart is a
/// fresh run from wave 1 on a new token, so it can't continue a run, only replace one;
/// the cap keeps it from becoming free retries.
const MAX_RESUMES: i32 = 2;
/// A token older than this is stale; the run is abandoned rather than scored.
const MAX_RUN_SECS: f64 = 2.0 * 3600.0;

fn g_wei(whole: u64) -> U256 {
    U256::from(whole) * U256::exp10(18)
}

/// What the winner receives from a pot of two `stake` deposits.
///
/// Integer division floors, so any fractional G$ stays in the pool rather than
/// being rounded in the winner's favour — the pool can never pay out more than it
/// took in, whatever the stake.
fn winner_payout(stake_g: i64) -> u64 {
    let pot = (stake_g as u64).saturating_mul(2);
    pot.saturating_mul(10_000 - HOUSE_CUT_BPS) / 10_000
}

/// Pure validation of a submitted duel score, extracted so the anti-cheat rules are
/// unit-testable without a database or a chain.
fn validate_score(score: i32, elapsed_secs: f64) -> Result<(), &'static str> {
    if score < 0 {
        return Err("score out of range");
    }
    if elapsed_secs > MAX_RUN_SECS {
        return Err("run too long — token stale");
    }
    // Sub-second submits are the cheapest possible forgery; require a real run.
    if elapsed_secs < MIN_RUN_SECS {
        return Err("run too short to be real");
    }
    if f64::from(score) > elapsed_secs * MAX_SCORE_PER_SEC {
        return Err("score too high for elapsed time");
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct DuelRow {
    id: Uuid,
    challenger_wallet: String,
    opponent_wallet: Option<String>,
    stake_g: i64,
    seed: i64,
    challenger_run_token: Option<String>,
    challenger_started_at: Option<DateTime<Utc>>,
    challenger_score: Option<i32>,
    opponent_run_token: Option<String>,
    opponent_started_at: Option<DateTime<Utc>>,
    opponent_score: Option<i32>,
    status: String,
    winner_wallet: Option<String>,
    invited_wallet: Option<String>,
    mode: String,
}

/// Signed authorisation for one stake. A duel stake is a deliberate, one-off,
/// potentially large payment, so it carries its own EIP-2612 permit for EXACTLY
/// that amount — the same primitive marketplace checkout and transfer-out use.
///
/// It deliberately does NOT ride the survival re-arm session allowance. That rail
/// is capped at 50 G$ on purpose, because it authorises many signature-free spends
/// during a run; the smallest duel stake is 100 G$ and the largest is 50,000, so
/// reusing it would have meant either rejecting every stake (which is what it did)
/// or raising a safety ceiling that exists for an unrelated feature.
#[derive(Deserialize)]
pub struct StakePermit {
    pub deadline: u64,
    pub v: u8,
    pub r: String,
    pub s: String,
    /// Player payments (services/payments.rs): the client's key for this payment,
    /// and the hash if the player's own wallet already sent it.
    #[serde(default)]
    pub pay_key: Option<String>,
    #[serde(default)]
    pub tx_hash: Option<String>,
}

/// Move `stake` from the player into the RewardPool using their signed permit.
/// Returns the tx hash.
async fn escrow_stake(
    state: &AppState,
    wallet: &str,
    stake_g: i64,
    permit: &StakePermit,
) -> Result<String, HttpResponse> {
    let chain = state.chain.as_ref().ok_or_else(|| {
        HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"}))
    })?;
    let owner: Address = wallet.parse().map_err(|_| {
        HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}))
    })?;
    let pool = chain.reward_pool_address().ok_or_else(|| {
        HttpResponse::ServiceUnavailable().json(json!({"error": "Duel escrow not configured"}))
    })?;

    // Player payments: the stake goes through the pool from the player's own wallet
    // (or the relay's payFor with the same signature when their send didn't land).
    if chain.payments_live() {
        let key = permit.pay_key.clone().filter(|k| crate::services::payments::valid_key(k))
            .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
        let need = g_wei(stake_g as u64);
        let signed = crate::services::payments::Permit { value: need, deadline: permit.deadline, v: permit.v, r: &permit.r, s: &permit.s };
        return match crate::services::payments::take(
            &state.db, chain, "duel_stake", wallet, &key, pool, need, Address::zero(), U256::zero(),
            permit.tx_hash.as_deref(), &signed,
        ).await {
            Ok(tx_hash) => {
                crate::handlers::ledger::insert_ledger_entry(
                    &state.db, wallet, "duel_stake",
                    rust_decimal::Decimal::from(-stake_g), Some(&tx_hash), None,
                    crate::services::chain_id::ChainId::Celo,
                ).await;
                Ok(tx_hash)
            }
            Err(e) => {
                tracing::error!("duel stake payment failed for {}: {}", wallet, e);
                Err(HttpResponse::BadGateway().json(json!({"error": "Stake transfer failed — nothing was charged", "detail": e})))
            }
        };
    }

    // Reject an expired signature before spending gas on a doomed permit tx.
    let now = chrono::Utc::now().timestamp().max(0) as u64;
    if permit.deadline <= now {
        return Err(HttpResponse::BadRequest()
            .json(json!({"error": "Signature expired — try again"})));
    }

    let need = g_wei(stake_g as u64);
    let balance = chain.g_balance(owner).await.unwrap_or_else(|_| U256::zero());
    if balance < need {
        return Err(HttpResponse::PaymentRequired().json(json!({
            "error": "Not enough G$ for this stake", "stake_g": stake_g,
        })));
    }

    match chain
        .transfer_g_for(owner, pool, need, permit.deadline, permit.v, &permit.r, &permit.s)
        .await
    {
        Ok(hash) => {
            let tx_hash = format!("{:?}", hash);
            crate::handlers::ledger::insert_ledger_entry(
                &state.db, wallet, "duel_stake",
                rust_decimal::Decimal::from(-stake_g), Some(&tx_hash), None,
                crate::services::chain_id::ChainId::Celo,
            ).await;
            Ok(tx_hash)
        }
        Err(e) => {
            tracing::error!("duel stake escrow failed for {}: {}", wallet, e);
            Err(HttpResponse::BadGateway().json(json!({"error": "Stake transfer failed — nothing was charged"})))
        }
    }
}

/// `ValorRewardPool.MAX_REWARD`: the most a single `distributeReward` may pay.
/// Anything above it reverts on-chain, so a bigger payout has to be split.
const MAX_REWARD_CHUNK_G: u64 = 10_000;

/// Split a payout into pool-sized chunks, each with its own on-chain reference.
///
/// A payout that fits in one chunk keeps the plain `ref_key` reference, exactly
/// as before chunking existed, so a duel settled earlier is still recognised as
/// paid and can never be paid twice. Larger payouts (a 25k or 50k stake tier)
/// never succeeded before, so their chunk references are free to be new.
fn payout_chunks(amount_g: u64, ref_key: &str) -> Vec<(u64, String)> {
    if amount_g <= MAX_REWARD_CHUNK_G {
        return vec![(amount_g, ref_key.to_string())];
    }
    let mut out = Vec::new();
    let mut left = amount_g;
    let mut i = 0;
    while left > 0 {
        let take = left.min(MAX_REWARD_CHUNK_G);
        out.push((take, format!("{ref_key}:chunk:{i}")));
        left -= take;
        i += 1;
    }
    out
}

/// Pay `amount_g` out of the RewardPool for `ref_key`, once. The on-chain reference
/// is the idempotency key: a replayed request finds the ref already used and pays
/// nothing, which is what makes a retried resolve safe.
///
/// Amounts above the pool's per-call cap go out as several transfers, each with
/// its own reference. If one fails, the ones before it stay paid and a retry pays
/// only the rest. Returns the last transfer's hash, or None when nothing new was
/// paid or any chunk failed.
async fn payout(state: &AppState, wallet: &str, amount_g: u64, ref_key: &str, category: &str) -> Option<String> {
    // A free duel settles with nothing to move — never send a zero transfer.
    if amount_g == 0 { return None; }
    let chain = state.chain.as_ref()?;
    let addr: Address = wallet.parse().ok()?;
    let chunks = payout_chunks(amount_g, ref_key);
    let total = chunks.len();
    let mut last_tx: Option<String> = None;

    for (i, (chunk_g, chunk_ref)) in chunks.into_iter().enumerate() {
        let reference = ethers::utils::keccak256(chunk_ref.as_bytes());
        if chain.reward_ref_used(reference).await.unwrap_or(false) {
            tracing::info!("duel payout {} already settled on-chain — skipping", chunk_ref);
            continue;
        }
        match chain.distribute_reward(addr, chunk_g, reference).await {
            Ok(Some(tx)) => {
                crate::handlers::ledger::insert_ledger_entry(
                    &state.db, wallet, category,
                    rust_decimal::Decimal::from(chunk_g), Some(&tx), None,
                    crate::services::chain_id::ChainId::Celo,
                ).await;
                last_tx = Some(tx);
            }
            Ok(None) => return None,
            Err(e) => {
                tracing::error!(
                    "duel payout FAILED for {} ({}, chunk {}/{} of {} G$): {} — re-run to resume",
                    wallet, ref_key, i + 1, total, amount_g, e,
                );
                return None;
            }
        }
    }
    last_tx
}

// ── Settlement ────────────────────────────────────────────────────────────────
//
// Each of these is a transfer out of the reward pool, made idempotent by an
// on-chain reference, so a replayed request cannot pay twice.

/// Pay the winner. Returns the settlement tx hash.
///
/// Player-sent path: the winnings become signed claims the winner's own wallet sends
/// (services/outbox.rs), so collecting them is the winner's own transaction; the relay
/// sends them if the winner doesn't within the grace period. The ledger entry and the
/// duel's payout_tx are written when each claim lands, so this returns None then.
async fn settle_win(state: &AppState, duel_id: Uuid, winner: &str, stake: i64) -> Option<String> {
    let take = winner_payout(stake);
    let ref_key = format!("duel:{duel_id}:{winner}");
    if take > 0 {
        if let (Some(chain), Ok(addr)) = (state.chain.as_ref(), winner.parse::<Address>()) {
            if chain.signed_records_live() {
                let mut issued = true;
                for (chunk_g, chunk_ref) in payout_chunks(take, &ref_key) {
                    let reference = ethers::utils::keccak256(chunk_ref.as_bytes());
                    if chain.reward_ref_used(reference).await.unwrap_or(false) { continue; }
                    match chain.sign_reward(false, addr, chunk_g, reference) {
                        Some(tx) => {
                            crate::services::outbox::issue(&state.db, &tx, winner,
                                json!({"source": "duel_win", "duel_id": duel_id.to_string(), "amount": chunk_g})).await;
                        }
                        None => { issued = false; break; }
                    }
                }
                if issued { return None; }
            }
        }
    }
    payout(state, winner, take, &ref_key, "duel_payout").await
}

/// The duel's win/loss as a player-sent BattleRecorded from the winner's own wallet
/// (`isBot` false, both wallets named). Keyed by the duel id, so it lands once.
/// No-op until signed records are live. Face-Off already records its result through
/// the arena's battle row, so only wave-race duels call this.
async fn record_duel_result(state: &AppState, duel_id: Uuid, winner: &str, loser: &str) {
    let (Some(chain), Ok(w), Ok(l)) = (state.chain.as_ref(), winner.parse::<Address>(), loser.parse::<Address>()) else { return };
    if !chain.signed_records_live() { return; }
    let tx = chain.sign_battle(crate::handlers::battles::uuid_to_bytes32(duel_id), w, l, 0, 0, false);
    crate::services::outbox::issue(&state.db, &tx, winner, json!({"duel_id": duel_id.to_string()})).await;
}

/// A player-sent record of `wallet`'s part in a duel, so each step is the player's own
/// transaction: an AttemptStarted with mode `duel_create`, `duel_join`, `duel_finish`
/// (score submitted), `duel_lost` or `duel_draw`. The winner's side is the BattleRecorded
/// (record_duel_result, or the arena's battle row for Face-Off). No-op until signed
/// records are live.
async fn record_duel_entry(state: &AppState, duel_id: Uuid, wallet: &str, mode: &str) {
    let (Some(chain), Ok(addr)) = (state.chain.as_ref(), wallet.parse::<Address>()) else { return };
    if !chain.signed_records_live() { return; }
    let id = ethers::utils::keccak256(format!("{mode}:{duel_id}:{wallet}").as_bytes());
    let tx = chain.sign_attempt(id, addr, mode);
    crate::services::outbox::issue_after(&state.db, &tx, wallet, json!({"duel_id": duel_id.to_string(), "player_sends": true}),
        crate::services::outbox::PLAYER_SENDS_GRACE_SECS).await;
}

/// Share Valor keeps from each stake when a duel ends without a winner through no
/// fault of ours: a draw, a duel nobody accepted before it expired, or one accepted
/// and never played (basis points). An admin void (a fault on our side) is free.
fn no_result_fee_bps() -> u64 {
    std::env::var("DUEL_NO_RESULT_FEE_BPS").ok().and_then(|v| v.parse().ok()).unwrap_or(1000).min(10_000)
}

/// A stake minus `fee_bps`; the kept part simply stays in the reward pool.
fn after_fee(stake_g: i64, fee_bps: u64) -> u64 {
    let stake = stake_g.max(0) as u64;
    stake - stake * fee_bps / 10_000
}

/// Refund both sides of a drawn duel, less the no-result fee when `charge_fee`.
async fn settle_draw(
    state: &AppState,
    duel_id: Uuid,
    challenger: &str,
    opponent: &str,
    stake: i64,
    charge_fee: bool,
) -> Vec<Option<String>> {
    let back = after_fee(stake, if charge_fee { no_result_fee_bps() } else { 0 });
    if back == 0 { return vec![None, None]; }
    let a = payout(state, challenger, back, &format!("duel:{duel_id}:draw:{challenger}"), "duel_refund").await;
    let b = payout(state, opponent, back, &format!("duel:{duel_id}:draw:{opponent}"), "duel_refund").await;
    vec![a, b]
}

/// Share of a staked duel Valor keeps when its challenger closes it themselves
/// before anyone accepts (basis points). An expired, refused or lost-race duel is
/// still refunded in full: only a player's own choice to back out costs them.
fn cancel_fee_bps() -> u64 {
    std::env::var("DUEL_CANCEL_FEE_BPS").ok().and_then(|v| v.parse().ok()).unwrap_or(5000).min(10_000)
}

/// What a challenger gets back for closing their own open duel: the stake minus
/// the cancel fee. The kept part simply stays in the reward pool.
fn cancel_refund(stake_g: i64) -> u64 {
    let stake = stake_g.max(0) as u64;
    stake - stake * cancel_fee_bps() / 10_000
}

/// Refund a cancelled duel's stake to the challenger.
async fn settle_cancel(state: &AppState, duel_id: Uuid, challenger: &str, stake: i64) -> Option<String> {
    payout(state, challenger, stake as u64, &format!("duel:{duel_id}:cancel"), "duel_refund").await
}

/// Resolve a `face_off` duel once a live match has ended. Called by the arena
/// server's match-end settlement task (see `services::arena_server`), not by
/// an HTTP handler — there is no client-facing route for this, because a live
/// match's winner is decided by the referee, not reported by either player.
///
/// `winner_wallet: None` means a draw (mutual timeout at equal HP); reuses the
/// exact same `settle_win`/`settle_draw` payout rails `wave_race` resolution
/// does, so the stake/house-cut/idempotency behaviour is identical between
/// modes — only how a winner gets decided differs.
pub async fn resolve_live_duel(
    state: &AppState,
    duel_id: Uuid,
    winner_wallet: Option<&str>,
    // false only for an admin void: a fault on our side refunds in full.
    charge_fee: bool,
) -> Result<HttpResponse, HttpResponse> {
    let duel: Option<DuelRow> = sqlx::query_as("SELECT * FROM duels WHERE id = $1")
        .bind(duel_id).fetch_optional(&state.db).await.unwrap_or(None);
    let duel = match duel {
        Some(d) => d,
        None => return Err(HttpResponse::NotFound().json(json!({"error": "Duel not found"}))),
    };
    if duel.mode != "face_off" {
        return Err(HttpResponse::BadRequest().json(json!({"error": "Not a face-off duel"})));
    }
    let opponent = match duel.opponent_wallet.clone() {
        Some(o) => o,
        None => return Err(HttpResponse::Conflict().json(json!({"error": "Duel was never accepted"}))),
    };

    // Same race-safety as resolve_if_complete: only the caller that flips
    // 'accepted' -> 'resolved' pays out, so a retried/duplicate match-end signal
    // from the arena server can't double-settle.
    let claimed = sqlx::query(
        "UPDATE duels SET status = 'resolved', resolved_at = now(), winner_wallet = $1 WHERE id = $2 AND status = 'accepted'",
    )
    .bind(winner_wallet).bind(duel_id).execute(&state.db).await;
    if claimed.map(|r| r.rows_affected()).unwrap_or(0) != 1 {
        return Ok(HttpResponse::Ok().json(json!({
            "id": duel_id, "resolved": true, "winner": duel.winner_wallet,
        })));
    }

    match winner_wallet {
        None => {
            record_duel_entry(state, duel_id, &duel.challenger_wallet, "duel_draw").await;
            record_duel_entry(state, duel_id, &opponent, "duel_draw").await;
            let txs = settle_draw(state, duel_id, &duel.challenger_wallet, &opponent, duel.stake_g, charge_fee).await;
            tracing::info!("face-off duel {} drawn — both refunded", duel_id);
            Ok(HttpResponse::Ok().json(json!({
                "id": duel_id, "resolved": true, "draw": true, "refund_txs": txs,
            })))
        }
        Some(winner) => {
            // The arena's battle row is the win/loss record (sent by the winner);
            // the loser gets their own record of the duel too.
            let loser = if winner == duel.challenger_wallet { opponent.clone() } else { duel.challenger_wallet.clone() };
            record_duel_entry(state, duel_id, &loser, "duel_lost").await;
            let take = winner_payout(duel.stake_g);
            let tx = settle_win(state, duel_id, winner, duel.stake_g).await;
            let _ = sqlx::query("UPDATE duels SET payout_tx = $1 WHERE id = $2")
                .bind(&tx).bind(duel_id).execute(&state.db).await;
            tracing::info!("face-off duel {} won by {} — paid {} G$", duel_id, winner, take);
            Ok(HttpResponse::Ok().json(json!({
                "id": duel_id, "resolved": true, "draw": false,
                "winner": winner, "winnings_g": take, "payout_tx": tx,
            })))
        }
    }
}

// ── POST /duels ───────────────────────────────────────────────────────────────
#[derive(Deserialize)]
pub struct CreateRequest {
    pub wallet: String,
    pub stake_g: i64,
    /// Set to challenge one specific friend instead of opening the stake to
    /// anyone. When present, only this wallet can accept — see accept_duel.
    #[serde(default)]
    pub invited_wallet: Option<String>,
    /// 'wave_race' (default, unchanged behaviour) or 'face_off'. See VALID_MODES.
    #[serde(default = "default_mode")]
    pub mode: String,
    /// Required for a staked duel; absent for a free one.
    #[serde(flatten)]
    pub permit: Option<StakePermit>,
}

/// Open a duel: escrow the challenger's stake and issue their run token.
///
/// The seed is generated here and never accepted from the client — otherwise a
/// challenger could shop for a layout they had already practised, which would make
/// the whole "same run for both players" premise worthless.
pub async fn create_duel(
    state: web::Data<AppState>,
    req: HttpRequest,
    body: web::Json<CreateRequest>,
) -> HttpResponse {
    let (wallet, stake_g) = (normalize_wallet(&body.wallet), body.stake_g);
    let paid = body.permit.as_ref().and_then(|p| Some((p.pay_key.clone()?, p.tx_hash.clone()?)));
    let resp = create_duel_inner(state.clone(), req, body).await;
    if !resp.status().is_success() {
        if let Some((key, tx)) = paid { refund_unconsumed_stake(&state, &wallet, stake_g, &key, &tx).await; }
    }
    resp
}

/// The player's own wallet paid a stake, but the duel request was then refused
/// (e.g. a double tap opening a second duel), so the stake was never used. Verify
/// the payment on-chain and send it back, once.
async fn refund_unconsumed_stake(state: &AppState, wallet: &str, stake_g: i64, key: &str, tx: &str) {
    let (Some(chain), Ok(payer), Ok(hash)) = (state.chain.as_ref(), wallet.parse::<Address>(), tx.trim().parse::<ethers::types::H256>()) else { return };
    let Some(pool) = chain.reward_pool_address() else { return };
    let reference = crate::services::payments::payment_ref("duel_stake", wallet, key);
    let ref_hex = format!("0x{}", hex::encode(reference));
    // Used by a duel already (escrow recorded it), or already refunded: nothing to do.
    let used: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM player_payments WHERE ref = $1 OR tx_hash = $2)")
        .bind(&ref_hex).bind(format!("{:?}", hash)).fetch_one(&state.db).await.unwrap_or(true);
    if used { return; }
    let need = g_wei(stake_g.max(0) as u64);
    if !matches!(chain.verify_player_payment(hash, payer, pool, need, Address::zero(), U256::zero(), reference).await, Ok(true)) {
        return;
    }
    let claimed = sqlx::query(
        "INSERT INTO player_payments (ref, wallet, purpose, tx_hash, sent_by, amount_wei) VALUES ($1, $2, 'duel_stake_refunded', $3, 'player', $4) ON CONFLICT DO NOTHING",
    )
    .bind(&ref_hex).bind(wallet).bind(format!("{:?}", hash))
    .bind(rust_decimal::Decimal::from(stake_g.max(0)) * rust_decimal::Decimal::from(1_000_000_000_000_000_000u64))
    .execute(&state.db).await.map(|r| r.rows_affected() == 1).unwrap_or(false);
    if !claimed { return; }
    crate::handlers::ledger::insert_ledger_entry(
        &state.db, wallet, "duel_stake", rust_decimal::Decimal::from(-stake_g), Some(&format!("{:?}", hash)), None,
        crate::services::chain_id::ChainId::Celo,
    ).await;
    let refunded = payout(state, wallet, stake_g.max(0) as u64, &format!("duel_refund:{:?}", hash), "duel_refund").await;
    tracing::warn!("duel stake {:?} from {} was paid but not used — refunded: {:?}", hash, wallet, refunded);
}

async fn create_duel_inner(
    state: web::Data<AppState>,
    req: HttpRequest,
    body: web::Json<CreateRequest>,
) -> HttpResponse {
    let ip = req.connection_info().realip_remote_addr().unwrap_or("unknown").to_string();
    if !state.battle_limiter.check(&ip) {
        return HttpResponse::TooManyRequests().json(json!({"error": "Too many duels. Slow down."}));
    }
    if !is_valid_wallet(&body.wallet) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    }
    let tiers = stake_tiers();
    if !is_free(body.stake_g) && !tiers.contains(&body.stake_g) {
        return HttpResponse::BadRequest().json(json!({
            "error": "Pick one of the standard stake amounts",
            "stake_tiers": tiers,
        }));
    }
    if !VALID_MODES.contains(&body.mode.as_str()) {
        return HttpResponse::BadRequest().json(json!({
            "error": "Unknown duel mode", "valid_modes": VALID_MODES,
        }));
    }
    let wallet = normalize_wallet(&body.wallet);
    if is_free(body.stake_g) {
        if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    }
    // Newcomers must be verified. Checked here rather than at the door so that a stake
    // the player already sent is refunded by the wrapper above.
    if crate::services::fraud_blocklist::is_blocked_str(&wallet) {
        return HttpResponse::Forbidden().json(json!({"error": "This wallet is blocked"}));
    }
    if let Some(resp) = crate::handlers::identity::refuse_unverified_newcomer(&state.db, &wallet).await { return resp; }

    let invited_wallet = match &body.invited_wallet {
        Some(w) if !is_valid_wallet(w) =>
            return HttpResponse::BadRequest().json(json!({"error": "Invalid invited wallet address"})),
        Some(w) => {
            let normalized = normalize_wallet(w);
            if normalized == wallet {
                return HttpResponse::BadRequest().json(json!({"error": "You can't challenge yourself"}));
            }
            Some(normalized)
        }
        None => None,
    };

    // Several open duels are fine, up to a cap, checked BEFORE escrowing so a request
    // over it never takes a stake.
    let open: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM duels WHERE challenger_wallet = $1 AND status = 'open'",
    )
    .bind(&wallet).fetch_one(&state.db).await.unwrap_or(0);
    if open >= MAX_OPEN_DUELS {
        return HttpResponse::Conflict().json(json!({
            "error": format!("You already have {} open duels — close one or wait for someone to accept", MAX_OPEN_DUELS),
        }));
    }

    let id = Uuid::new_v4();

    let stake_tx = if is_free(body.stake_g) {
        None
    } else {
        let Some(permit) = body.permit.as_ref() else {
            return HttpResponse::BadRequest().json(json!({"error": "A staked duel needs a signed stake"}));
        };
        match escrow_stake(&state, &wallet, body.stake_g, permit).await {
            Ok(tx) => Some(tx),
            Err(resp) => return resp,
        }
    };

    // face_off never uses the run-token/elapsed-time anti-cheat anchor — a live
    // match is refereed directly, so there's no independent "run" to prove was
    // real. Leaving these NULL for face_off rows is what tells resolve_if_complete
    // (wave_race-only) and resolve_live_duel (face_off-only) apart at a glance.
    let (token, started_at) = if body.mode == "wave_race" {
        (Some(Uuid::new_v4().to_string()), Some(Utc::now()))
    } else {
        (None, None)
    };
    // Positive seed only: the client feeds it to a uint-based PRNG. Still
    // generated for face_off even though it's unused there — cheaper than making
    // the column nullable for one mode that doesn't need it.
    let seed = (Uuid::new_v4().as_u128() as i64).abs();

    let inserted = sqlx::query(
        "INSERT INTO duels (id, challenger_wallet, stake_g, seed,
                            challenger_run_token, challenger_started_at, status,
                            invited_wallet, mode)
         VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8)",
    )
    .bind(id).bind(&wallet).bind(body.stake_g).bind(seed)
    .bind(&token).bind(started_at).bind(&invited_wallet).bind(&body.mode)
    .execute(&state.db).await;

    if let Err(e) = inserted {
        // The stake is already on-chain. Refund rather than strand it.
        tracing::error!("duel insert failed after escrow for {}: {} — refunding", wallet, e);
        let refunded = settle_cancel(&state, id, &wallet, body.stake_g).await;
        return HttpResponse::InternalServerError().json(json!({
            "error": "Could not open the duel — your stake was refunded",
            "refund_tx": refunded,
        }));
    }

    if let Some(ref invited) = invited_wallet {
        let challenger_name = display_name(&state.db, &wallet).await.unwrap_or_else(|| "A friend".into());
        notify(
            &state, invited.clone(), "duel",
            format!("{challenger_name} challenged you to {} — tap to accept", duel_phrase(&body.mode, body.stake_g)),
            duel_link(&body.mode, id),
        );
    }

    record_duel_entry(&state, id, &wallet, "duel_create").await;
    let takes = winner_payout(body.stake_g);
    tracing::info!("duel {} ({}) opened by {} for {} G$", id, body.mode, wallet, body.stake_g);
    HttpResponse::Ok().json(json!({
        "id": id, "mode": body.mode, "seed": seed, "stake_g": body.stake_g,
        "run_token": token, "stake_tx": stake_tx,
        "winner_takes_g": takes,
    }))
}

// ── POST /duels/{id}/accept ───────────────────────────────────────────────────
#[derive(Deserialize)]
pub struct AcceptRequest {
    pub wallet: String,
    /// Required for a staked duel; absent for a free one.
    #[serde(flatten)]
    pub permit: Option<StakePermit>,
}

pub async fn accept_duel(
    state: web::Data<AppState>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<AcceptRequest>,
) -> HttpResponse {
    let id = *path;
    let wallet = normalize_wallet(&body.wallet);
    let paid = body.permit.as_ref().and_then(|p| Some((p.pay_key.clone()?, p.tx_hash.clone()?)));
    let resp = accept_duel_inner(state.clone(), req, path, body).await;
    if !resp.status().is_success() {
        if let Some((key, tx)) = paid {
            let stake: Option<i64> = sqlx::query_scalar("SELECT stake_g FROM duels WHERE id = $1")
                .bind(id).fetch_optional(&state.db).await.ok().flatten();
            if let Some(stake_g) = stake { refund_unconsumed_stake(&state, &wallet, stake_g, &key, &tx).await; }
        }
    }
    resp
}

async fn accept_duel_inner(
    state: web::Data<AppState>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<AcceptRequest>,
) -> HttpResponse {
    let id = path.into_inner();
    if !is_valid_wallet(&body.wallet) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    }
    let wallet = normalize_wallet(&body.wallet);
    // Newcomers must be verified. Checked here rather than at the door so that a stake
    // the player already sent is refunded by the wrapper above.
    if crate::services::fraud_blocklist::is_blocked_str(&wallet) {
        return HttpResponse::Forbidden().json(json!({"error": "This wallet is blocked"}));
    }
    if let Some(resp) = crate::handlers::identity::refuse_unverified_newcomer(&state.db, &wallet).await { return resp; }

    let duel: Option<DuelRow> = sqlx::query_as("SELECT * FROM duels WHERE id = $1")
        .bind(id).fetch_optional(&state.db).await.unwrap_or(None);
    let duel = match duel {
        Some(d) => d,
        None => return HttpResponse::NotFound().json(json!({"error": "Duel not found"})),
    };
    if duel.status != "open" {
        return HttpResponse::Conflict().json(json!({"error": "That duel is no longer open"}));
    }
    if duel.challenger_wallet == wallet {
        return HttpResponse::BadRequest().json(json!({"error": "You can't accept your own duel"}));
    }
    if let Some(ref invited) = duel.invited_wallet {
        if invited != &wallet {
            // Same response as "not found" rather than "forbidden" — a targeted
            // challenge shouldn't confirm its own existence to a wallet it wasn't
            // sent to.
            return HttpResponse::NotFound().json(json!({"error": "Duel not found"}));
        }
    }

    let stake_tx = if is_free(duel.stake_g) {
        if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
        None
    } else {
        let Some(permit) = body.permit.as_ref() else {
            return HttpResponse::BadRequest().json(json!({"error": "A staked duel needs a signed stake"}));
        };
        match escrow_stake(&state, &wallet, duel.stake_g, permit).await {
            Ok(tx) => Some(tx),
            Err(resp) => return resp,
        }
    };

    // Same reasoning as create_duel: face_off has no async run to token/time.
    let token = if duel.mode == "wave_race" { Some(Uuid::new_v4().to_string()) } else { None };
    let now = Utc::now();
    let opponent_started_at = if duel.mode == "wave_race" { Some(now) } else { None };
    // Conditional on status = 'open' so two simultaneous accepts can't both win the
    // duel; the loser of the race is refunded rather than left staked into nothing.
    let claimed = sqlx::query(
        "UPDATE duels SET opponent_wallet = $1, opponent_run_token = $2,
                          opponent_started_at = $3, status = 'accepted', accepted_at = $4
         WHERE id = $5 AND status = 'open'",
    )
    .bind(&wallet).bind(&token).bind(opponent_started_at).bind(now).bind(id)
    .execute(&state.db).await;

    let won_race = claimed.map(|r| r.rows_affected() == 1).unwrap_or(false);
    if !won_race {
        tracing::warn!("duel {} accept race lost by {} — refunding", id, wallet);
        let refunded = match &stake_tx {
            Some(tx) => payout(&state, &wallet, duel.stake_g as u64, &format!("duel_refund:{tx}"), "duel_refund").await,
            None => None,
        };
        return HttpResponse::Conflict().json(json!({
            "error": "Someone accepted first — your stake was refunded",
            "refund_tx": refunded,
        }));
    }

    let accepter_name = display_name(&state.db, &wallet).await.unwrap_or_else(|| "A player".into());
    let ready = if duel.mode == "face_off" { "join the arena now" } else { "your run is waiting" };
    notify(
        &state, duel.challenger_wallet.clone(), "duel",
        format!("{accepter_name} accepted {} — {ready}", duel_phrase(&duel.mode, duel.stake_g)),
        duel_link(&duel.mode, id),
    );

    record_duel_entry(&state, id, &wallet, "duel_join").await;
    let takes = winner_payout(duel.stake_g);
    tracing::info!("duel {} ({}) accepted by {}", id, duel.mode, wallet);
    HttpResponse::Ok().json(json!({
        "id": id, "mode": duel.mode, "seed": duel.seed, "stake_g": duel.stake_g,
        "run_token": token, "stake_tx": stake_tx,
        "winner_takes_g": takes,
    }))
}

// ── POST /duels/{id}/resume ───────────────────────────────────────────────────
// Play your wave-race run if you left before finishing it: the challenger of an open
// or accepted duel, or the opponent of an accepted one, with no score in yet. Issues
// a fresh run token (the old one stops working) and restarts the clock, at most
// MAX_RESUMES times per side. Player-authed.
#[derive(Deserialize)]
pub struct ResumeRequest {
    pub wallet: String,
}

pub async fn resume_duel(
    state: web::Data<AppState>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<ResumeRequest>,
) -> HttpResponse {
    let id = path.into_inner();
    if !is_valid_wallet(&body.wallet) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    }
    let wallet = normalize_wallet(&body.wallet);
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let duel: Option<DuelRow> = sqlx::query_as("SELECT * FROM duels WHERE id = $1")
        .bind(id).fetch_optional(&state.db).await.unwrap_or(None);
    let Some(duel) = duel else {
        return HttpResponse::NotFound().json(json!({"error": "Duel not found"}));
    };
    if duel.mode != "wave_race" {
        return HttpResponse::BadRequest().json(json!({"error": "Only a wave-race run can be resumed"}));
    }
    let is_challenger = duel.challenger_wallet == wallet;
    let is_opponent = duel.opponent_wallet.as_deref() == Some(wallet.as_str());
    let (side, score, open_ok) = if is_challenger {
        ("challenger", duel.challenger_score, true)
    } else if is_opponent {
        ("opponent", duel.opponent_score, false)
    } else {
        return HttpResponse::Forbidden().json(json!({"error": "You are not in this duel"}));
    };
    let status_ok = duel.status == "accepted" || (open_ok && duel.status == "open");
    if !status_ok {
        return HttpResponse::Conflict().json(json!({"error": "That duel is not waiting on your run"}));
    }
    if score.is_some() {
        return HttpResponse::Conflict().json(json!({"error": "You already finished your run"}));
    }
    let token = Uuid::new_v4().to_string();
    let updated = sqlx::query(&format!(
        "UPDATE duels SET {side}_run_token = $1, {side}_started_at = now(), {side}_resumes = {side}_resumes + 1
         WHERE id = $2 AND {side}_score IS NULL AND {side}_resumes < $3 AND status IN ('open','accepted')"
    ))
    .bind(&token).bind(id).bind(MAX_RESUMES)
    .execute(&state.db).await
    .map(|r| r.rows_affected() == 1)
    .unwrap_or(false);
    if !updated {
        return HttpResponse::Conflict().json(json!({
            "error": format!("You've already restarted this run {} times — finish it or let it lapse", MAX_RESUMES),
        }));
    }
    tracing::info!("duel {} run resumed by {} ({})", id, wallet, side);
    HttpResponse::Ok().json(json!({
        "id": id, "mode": duel.mode, "seed": duel.seed, "stake_g": duel.stake_g,
        "run_token": token, "winner_takes_g": winner_payout(duel.stake_g),
    }))
}

// ── POST /duels/{id}/submit ───────────────────────────────────────────────────
#[derive(Deserialize)]
pub struct SubmitRequest {
    pub wallet: String,
    pub run_token: String,
    pub score: i32,
}

/// Record one side's score and resolve the duel once both are in.
pub async fn submit_duel_score(
    state: web::Data<AppState>,
    path: web::Path<Uuid>,
    body: web::Json<SubmitRequest>,
) -> HttpResponse {
    let id = path.into_inner();
    if !is_valid_wallet(&body.wallet) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    }
    let wallet = normalize_wallet(&body.wallet);

    let duel: Option<DuelRow> = sqlx::query_as("SELECT * FROM duels WHERE id = $1")
        .bind(id).fetch_optional(&state.db).await.unwrap_or(None);
    let duel = match duel {
        Some(d) => d,
        None => return HttpResponse::NotFound().json(json!({"error": "Duel not found"})),
    };
    if duel.status == "resolved" || duel.status == "cancelled" {
        return HttpResponse::Conflict().json(json!({"error": "That duel is already finished"}));
    }

    // Which side is submitting, and does their token match? An unknown wallet or a
    // wrong/reused token is rejected outright — the token is the only proof the run
    // was started through us, and it carries the start time we measure against.
    let is_challenger = duel.challenger_wallet == wallet;
    let is_opponent = duel.opponent_wallet.as_deref() == Some(wallet.as_str());
    let (expected_token, started_at, already) = if is_challenger {
        (duel.challenger_run_token.clone(), duel.challenger_started_at, duel.challenger_score)
    } else if is_opponent {
        (duel.opponent_run_token.clone(), duel.opponent_started_at, duel.opponent_score)
    } else {
        return HttpResponse::Forbidden().json(json!({"error": "You are not in this duel"}));
    };
    if expected_token.as_deref() != Some(body.run_token.as_str()) {
        return HttpResponse::Forbidden().json(json!({"error": "Invalid run token"}));
    }
    if already.is_some() {
        return HttpResponse::Conflict().json(json!({"error": "You already submitted a score"}));
    }
    let started = match started_at {
        Some(t) => t,
        None => return HttpResponse::Conflict().json(json!({"error": "No open run for this duel"})),
    };

    let elapsed = (Utc::now() - started).num_milliseconds() as f64 / 1000.0;
    if let Err(reason) = validate_score(body.score, elapsed) {
        tracing::warn!("duel {} score rejected for {}: {} (score={}, {:.1}s)", id, wallet, reason, body.score, elapsed);
        return HttpResponse::BadRequest().json(json!({"error": reason}));
    }

    let col = if is_challenger { "challenger_score" } else { "opponent_score" };
    let stored = sqlx::query(&format!(
        "UPDATE duels SET {} = $1 WHERE id = $2 AND {} IS NULL", col, col
    ))
    .bind(body.score).bind(id)
    .execute(&state.db).await;
    if stored.map(|r| r.rows_affected()).unwrap_or(0) != 1 {
        return HttpResponse::Conflict().json(json!({"error": "You already submitted a score"}));
    }
    // The player's own record that they finished their duel run.
    record_duel_entry(&state, id, &wallet, "duel_finish").await;

    resolve_if_complete(&state, id).await
}

/// Resolve once both sides have scored. Safe to call repeatedly: the status guard
/// lets exactly one caller do the payout, and the on-chain reference makes even a
/// duplicated payout a no-op.
async fn resolve_if_complete(state: &AppState, id: Uuid) -> HttpResponse {
    let duel: Option<DuelRow> = sqlx::query_as("SELECT * FROM duels WHERE id = $1")
        .bind(id).fetch_optional(&state.db).await.unwrap_or(None);
    let duel = match duel {
        Some(d) => d,
        None => return HttpResponse::NotFound().json(json!({"error": "Duel not found"})),
    };

    let (cs, os) = match (duel.challenger_score, duel.opponent_score) {
        (Some(c), Some(o)) => (c, o),
        _ => {
            return HttpResponse::Ok().json(json!({
                "id": id, "status": duel.status, "resolved": false,
                "waiting_on_opponent": true,
            }))
        }
    };
    let opponent = match duel.opponent_wallet.clone() {
        Some(o) => o,
        None => return HttpResponse::Ok().json(json!({"id": id, "resolved": false})),
    };

    // Claim the right to pay out. Only the caller that flips 'accepted' -> 'resolved'
    // proceeds; a concurrent one falls through to reporting the result.
    let claimed = sqlx::query(
        "UPDATE duels SET status = 'resolved', resolved_at = now() WHERE id = $1 AND status = 'accepted'",
    )
    .bind(id).execute(&state.db).await;
    if claimed.map(|r| r.rows_affected()).unwrap_or(0) != 1 {
        return HttpResponse::Ok().json(json!({
            "id": id, "resolved": true, "challenger_score": cs, "opponent_score": os,
            "winner": duel.winner_wallet,
        }));
    }


    // A draw refunds both stakes and takes NO cut. Taking a cut from a duel nobody
    // won would be the house charging for a non-result.
    if cs == os {
        record_duel_entry(state, id, &duel.challenger_wallet, "duel_draw").await;
        record_duel_entry(state, id, &opponent, "duel_draw").await;
        let txs = settle_draw(state, id, &duel.challenger_wallet, &opponent, duel.stake_g, true).await;
        tracing::info!("duel {} drawn at {} — both refunded", id, cs);
        return HttpResponse::Ok().json(json!({
            "id": id, "resolved": true, "draw": true,
            "challenger_score": cs, "opponent_score": os,
            "refund_txs": txs,
        }));
    }

    let winner = if cs > os { duel.challenger_wallet.clone() } else { opponent.clone() };
    let loser = if cs > os { opponent.clone() } else { duel.challenger_wallet.clone() };
    let take = winner_payout(duel.stake_g);
    record_duel_result(state, id, &winner, &loser).await;
    record_duel_entry(state, id, &loser, "duel_lost").await;
    let tx = settle_win(state, id, &winner, duel.stake_g).await;

    let _ = sqlx::query("UPDATE duels SET winner_wallet = $1, payout_tx = $2 WHERE id = $3")
        .bind(&winner).bind(&tx).bind(id).execute(&state.db).await;

    tracing::info!(
        "duel {} won by {} ({} vs {}) — paid {} G$",
        id, winner, cs, os, take
    );
    HttpResponse::Ok().json(json!({
        "id": id, "resolved": true, "draw": false,
        "winner": winner, "winnings_g": take,
        "challenger_score": cs, "opponent_score": os,
        "payout_tx": tx,
    }))
}

// ── POST /duels/{id}/cancel ───────────────────────────────────────────────────
/// Cancelling only refunds money, so it carries no permit — asking a player to
/// sign a payment authorisation to get their own stake back would be nonsense.
#[derive(Deserialize)]
pub struct CancelRequest {
    pub wallet: String,
}

/// Withdraw an unaccepted duel and refund the stake. Only valid while 'open' —
/// once someone has staked against you, the duel has to play out.
pub async fn cancel_duel(
    state: web::Data<AppState>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<CancelRequest>,
) -> HttpResponse {
    let id = path.into_inner();
    if !is_valid_wallet(&body.wallet) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    }
    let wallet = normalize_wallet(&body.wallet);
    // The body's wallet alone proved nothing: anyone could cancel anyone's open
    // duel. Only its owner, signed in, may.
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    let duel: Option<DuelRow> = sqlx::query_as("SELECT * FROM duels WHERE id = $1")
        .bind(id).fetch_optional(&state.db).await.unwrap_or(None);
    let duel = match duel {
        Some(d) => d,
        None => return HttpResponse::NotFound().json(json!({"error": "Duel not found"})),
    };
    if duel.challenger_wallet != wallet {
        return HttpResponse::Forbidden().json(json!({"error": "Not your duel"}));
    }

    let claimed = sqlx::query("UPDATE duels SET status = 'cancelled', resolved_at = now() WHERE id = $1 AND status = 'open'")
        .bind(id).execute(&state.db).await;
    if claimed.map(|r| r.rows_affected()).unwrap_or(0) != 1 {
        return HttpResponse::Conflict().json(json!({"error": "That duel can no longer be cancelled"}));
    }

    // The challenger chose to back out, so Valor keeps the cancel fee; the rest is refunded.
    let refund_g = cancel_refund(duel.stake_g);
    let fee_g = (duel.stake_g.max(0) as u64) - refund_g;
    let tx = if refund_g > 0 {
        payout(&state, &wallet, refund_g, &format!("duel:{id}:cancel"), "duel_refund").await
    } else { None };
    tracing::info!("duel {} cancelled by {} — refunded {} G$, kept {} G$ cancel fee", id, wallet, refund_g, fee_g);
    HttpResponse::Ok().json(json!({
        "id": id, "cancelled": true, "refund_tx": tx, "refund_g": refund_g, "cancel_fee_g": fee_g,
    }))
}

// ── GET /duels/quick-match ────────────────────────────────────────────────────
#[derive(Deserialize)]
pub struct QuickMatchQuery {
    pub wallet: String,
    pub stake_g: i64,
}

/// Quick Match: the oldest open, public Face-Off at this stake whose creator is
/// in the arena RIGHT NOW waiting for an opponent. The client accepts it (staked:
/// with a signed permit, as any accept) and joins the arena, which pairs them on
/// the spot. `duel: null` means nobody is waiting — the client then opens its own
/// open duel at that stake and waits in the arena to be found.
///
/// Read-only, so no auth: it reveals nothing the public open-duel list doesn't.
pub async fn quick_match(state: web::Data<AppState>, q: web::Query<QuickMatchQuery>) -> HttpResponse {
    if !is_valid_wallet(&q.wallet) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    }
    if !is_free(q.stake_g) && !stake_tiers().contains(&q.stake_g) {
        return HttpResponse::BadRequest().json(json!({"error": "Pick one of the standard stake amounts"}));
    }
    let wallet = normalize_wallet(&q.wallet);

    let (reply, rx) = tokio::sync::oneshot::channel();
    let waiting: Vec<Uuid> = if state.arena_server.tx
        .send(crate::services::arena_server::ServerMsg::WaitingSnapshot { reply }).is_ok()
    {
        tokio::time::timeout(std::time::Duration::from_secs(2), rx).await.ok().and_then(|r| r.ok()).unwrap_or_default()
    } else {
        Vec::new()
    };
    if waiting.is_empty() {
        return HttpResponse::Ok().json(json!({ "duel": null }));
    }

    let found: Option<(Uuid, String, Option<String>)> = sqlx::query_as(
        "SELECT d.id, d.challenger_wallet, COALESCE(NULLIF(p.username, ''), p.character_name)
         FROM duels d LEFT JOIN players p ON p.wallet_address = d.challenger_wallet
         WHERE d.mode = 'face_off' AND d.status = 'open' AND d.invited_wallet IS NULL
           AND d.stake_g = $1 AND d.challenger_wallet <> $2 AND d.id = ANY($3)
         ORDER BY d.created_at ASC LIMIT 1",
    )
    .bind(q.stake_g).bind(&wallet).bind(&waiting)
    .fetch_optional(&state.db).await.unwrap_or(None);

    match found {
        Some((id, challenger, name)) => HttpResponse::Ok().json(json!({
            "duel": { "id": id, "stake_g": q.stake_g, "challenger": challenger, "challenger_name": name },
        })),
        None => HttpResponse::Ok().json(json!({ "duel": null })),
    }
}

// ── GET /duels ────────────────────────────────────────────────────────────────
#[derive(Deserialize)]
pub struct ListQuery {
    /// Optional wallet — when present, also returns that player's own duels.
    pub wallet: Option<String>,
}

pub async fn list_duels(state: web::Data<AppState>, q: web::Query<ListQuery>) -> HttpResponse {
    // Join the player so the lobby can show a warrior rather than a hex string —
    // an address tells you nothing about who you are about to stake against.
    // COALESCE order matches how players are named elsewhere: username first,
    // character name as the fallback.
    //
    // Invited (friend-targeted) duels are excluded from this public list — they
    // are reserved for one wallet and surface separately below as `invited`, or
    // this would show a "private" challenge to everyone and let them discover it
    // even though accepting it would still be rejected.
    let open: Vec<(Uuid, String, Option<String>, i64, DateTime<Utc>, String)> = sqlx::query_as(
        "SELECT d.id, d.challenger_wallet,
                COALESCE(NULLIF(p.username, ''), p.character_name) AS challenger_name,
                d.stake_g, d.created_at, d.mode
         FROM duels d
         LEFT JOIN players p ON p.wallet_address = d.challenger_wallet
         WHERE d.status = 'open' AND d.invited_wallet IS NULL
         ORDER BY d.created_at DESC LIMIT 50",
    )
    .fetch_all(&state.db).await.unwrap_or_default();

    let open_json: Vec<_> = open.into_iter().map(|(id, w, name, stake, at, mode)| json!({
        "id": id, "challenger": w, "challenger_name": name, "stake_g": stake,
        "winner_takes_g": winner_payout(stake), "created_at": at, "mode": mode,
    })).collect();

    let invited_json = match q.wallet.as_deref().filter(|w| is_valid_wallet(w)) {
        Some(w) => {
            let wallet = normalize_wallet(w);
            let rows: Vec<(Uuid, String, Option<String>, i64, DateTime<Utc>, String)> = sqlx::query_as(
                "SELECT d.id, d.challenger_wallet,
                        COALESCE(NULLIF(p.username, ''), p.character_name) AS challenger_name,
                        d.stake_g, d.created_at, d.mode
                 FROM duels d
                 LEFT JOIN players p ON p.wallet_address = d.challenger_wallet
                 WHERE d.status = 'open' AND d.invited_wallet = $1
                 ORDER BY d.created_at DESC LIMIT 25",
            )
            .bind(&wallet).fetch_all(&state.db).await.unwrap_or_default();
            rows.into_iter().map(|(id, w, name, stake, at, mode)| json!({
                "id": id, "challenger": w, "challenger_name": name, "stake_g": stake,
                "winner_takes_g": winner_payout(stake), "created_at": at, "mode": mode,
            })).collect()
        }
        None => vec![],
    };

    let mine_json = match q.wallet.as_deref().filter(|w| is_valid_wallet(w)) {
        Some(w) => {
            let wallet = normalize_wallet(w);
            #[allow(clippy::type_complexity)]
            let rows: Vec<(Uuid, String, Option<String>, Option<String>, Option<String>, i64, String, Option<String>, Option<i32>, Option<i32>, String, i32, i32)> =
                sqlx::query_as(
                    "SELECT d.id, d.challenger_wallet,
                            COALESCE(NULLIF(pc.username, ''), pc.character_name) AS challenger_name,
                            d.opponent_wallet,
                            COALESCE(NULLIF(po.username, ''), po.character_name) AS opponent_name,
                            d.stake_g, d.status, d.winner_wallet,
                            d.challenger_score, d.opponent_score, d.mode,
                            d.challenger_resumes, d.opponent_resumes
                     FROM duels d
                     LEFT JOIN players pc ON pc.wallet_address = d.challenger_wallet
                     LEFT JOIN players po ON po.wallet_address = d.opponent_wallet
                     WHERE d.challenger_wallet = $1 OR d.opponent_wallet = $1
                     ORDER BY d.created_at DESC LIMIT 25",
                )
                .bind(&wallet).fetch_all(&state.db).await.unwrap_or_default();
            rows.into_iter().map(|(id, c, cn, o, on, stake, status, winner, cs, os, mode, cr, or)| {
                json!({
                    "id": id, "challenger": c, "challenger_name": cn,
                    "opponent": o, "opponent_name": on, "stake_g": stake,
                    "status": status, "winner": winner,
                    "challenger_score": cs, "opponent_score": os, "mode": mode,
                    "challenger_resumes": cr, "opponent_resumes": or,
                })
            }).collect()
        }
        None => vec![],
    };

    let tiers = stake_tiers();
    HttpResponse::Ok().json(json!({
        "open": open_json,
        "invited": invited_json,
        "mine": mine_json,
        "stake_tiers": tiers,
        "min_stake_g": tiers.first().copied().unwrap_or(MIN_STAKE_G),
        // Friendly (stake 0) duels are accepted. The client shows "Free" only when
        // the API says so, the same contract check `stake_tiers` already is.
        "free_allowed": true,
        "max_stake_g": tiers.last().copied().unwrap_or(MAX_STAKE_G),
        "house_cut_bps": HOUSE_CUT_BPS,
        // Share of a staked duel kept when its challenger closes it before anyone accepts.
        "cancel_fee_bps": cancel_fee_bps(),
        // Share of each stake kept on a draw, an expired open duel, or one never played.
        "no_result_fee_bps": no_result_fee_bps(),
        "max_open_duels": MAX_OPEN_DUELS,
        "max_resumes": MAX_RESUMES,
    }))
}

// ── POST /admin/duels/{id}/void ─────────────────────────────────────────────
//
// Manual recovery for an `accepted` duel whose live match never actually
// happened — most concretely, a `face_off` duel where one or both sides never
// connected to /ws/arena, so the room never paired and nothing will ever call
// resolve_live_duel on its own. Until Phase 5's AFK/leaver handling exists,
// this is the only way an accepted-but-dead duel's stake gets back to the
// players rather than sitting in the pool forever.
//
// Deliberately just a refund (same as a draw), never a forced win — an admin
// voiding a duel has no way to know who "should" have won a fight that never
// happened, and awarding one side would be indistinguishable from favoritism.
// Reuses resolve_live_duel/settle_draw exactly, so this is not a parallel
// payout path: same idempotent on-chain reference, same no-house-cut-on-draw
// rule as every other draw in the system.
pub async fn void_duel(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<Uuid>,
) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) { return resp; }
    let id = path.into_inner();

    let duel: Option<DuelRow> = sqlx::query_as("SELECT * FROM duels WHERE id = $1")
        .bind(id).fetch_optional(&state.db).await.unwrap_or(None);
    let duel = match duel {
        Some(d) => d,
        None => return HttpResponse::NotFound().json(json!({"error": "Duel not found"})),
    };
    if duel.status != "accepted" {
        return HttpResponse::Conflict().json(json!({
            "error": "Only an accepted (unresolved) duel can be voided", "status": duel.status,
        }));
    }

    match resolve_live_duel(&state, id, None, false).await {
        Ok(resp) => resp,
        Err(resp) => resp,
    }
}

// ── Expiry sweep (scheduler) ─────────────────────────────────────────────────
//
// Nothing else ever settles a duel that stalls, so without this a stake can sit in
// the pool forever: a challenge nobody accepts, a wave race where a player never
// submits, a Face-Off whose players never show up. Every path below reuses the
// normal settlement rails, so references, idempotency and the house cut are the
// same as a duel that finished on its own.

/// Hours an open challenge waits for an opponent before its stake is refunded.
fn open_ttl_hours() -> i64 {
    std::env::var("DUEL_OPEN_TTL_HOURS").ok().and_then(|v| v.parse().ok()).unwrap_or(72)
}

/// Hours an accepted Face-Off may go unplayed before it is voided as a draw.
fn face_off_ttl_hours() -> i64 {
    std::env::var("DUEL_FACEOFF_TTL_HOURS").ok().and_then(|v| v.parse().ok()).unwrap_or(24)
}

/// Slack past the longest legal run before a missing wave-race score is final, so
/// a score submitted in the last seconds of a run is never beaten by the sweep.
const RUN_GRACE_SECS: i64 = 10 * 60;

/// How many stalled duels one sweep settles. Each costs one or more chain txs, so
/// a backlog drains over a few ticks instead of in one burst.
const SWEEP_BATCH: i64 = 25;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Side { Challenger, Opponent }

#[derive(Debug, PartialEq, Eq)]
enum ExpiryOutcome {
    /// Open and stale: cancel and refund the challenger.
    RefundChallenger,
    /// Accepted wave race where only one side ever scored: that side wins.
    Forfeit(Side),
    /// Accepted and nobody can finish it: refund both, no cut.
    RefundBoth,
    /// Both scores are in but resolution never ran (a crash between the two).
    Resolve,
}

/// What, if anything, should happen to a duel now. Pure, so the rules are testable.
fn expiry_outcome(
    mode: &str,
    status: &str,
    created_at: DateTime<Utc>,
    accepted_at: Option<DateTime<Utc>>,
    challenger_score: Option<i32>,
    opponent_score: Option<i32>,
    now: DateTime<Utc>,
) -> Option<ExpiryOutcome> {
    let run_over = |start: DateTime<Utc>| (now - start).num_seconds() > MAX_RUN_SECS as i64 + RUN_GRACE_SECS;
    match status {
        "open" => {
            let stale = (now - created_at).num_hours() >= open_ttl_hours();
            // A wave-race challenger whose own run ended without a score can no
            // longer win, so waiting for an opponent would only hand them a free pot.
            let dead_run = mode == "wave_race" && challenger_score.is_none() && run_over(created_at);
            (stale || dead_run).then_some(ExpiryOutcome::RefundChallenger)
        }
        "accepted" if mode == "wave_race" => {
            // The challenger's run started at creation, the opponent's at acceptance,
            // so once the later one is over no new score can ever arrive.
            let accepted = accepted_at.unwrap_or(created_at);
            match (challenger_score, opponent_score) {
                (Some(_), Some(_)) => Some(ExpiryOutcome::Resolve),
                _ if !run_over(accepted) => None,
                (Some(_), None) => Some(ExpiryOutcome::Forfeit(Side::Challenger)),
                (None, Some(_)) => Some(ExpiryOutcome::Forfeit(Side::Opponent)),
                (None, None) => Some(ExpiryOutcome::RefundBoth),
            }
        }
        "accepted" if mode == "face_off" => {
            let accepted = accepted_at.unwrap_or(created_at);
            ((now - accepted).num_hours() >= face_off_ttl_hours()).then_some(ExpiryOutcome::RefundBoth)
        }
        _ => None,
    }
}

#[derive(sqlx::FromRow)]
struct StalledDuel {
    id: Uuid,
    mode: String,
    status: String,
    challenger_wallet: String,
    opponent_wallet: Option<String>,
    stake_g: i64,
    challenger_score: Option<i32>,
    opponent_score: Option<i32>,
    created_at: DateTime<Utc>,
    accepted_at: Option<DateTime<Utc>>,
}

/// Duel ids with a Face-Off match being fought right now, or None if the arena
/// did not answer (then Face-Offs are skipped this tick rather than risk voiding
/// a live fight).
async fn live_face_off_ids(state: &AppState) -> Option<std::collections::HashSet<Uuid>> {
    let (reply, rx) = tokio::sync::oneshot::channel();
    state.arena_server.tx
        .send(crate::services::arena_server::ServerMsg::LiveSnapshot { reply })
        .ok()?;
    let live = tokio::time::timeout(std::time::Duration::from_secs(5), rx).await.ok()?.ok()?;
    Some(live.into_iter().map(|m| m.duel_id).collect())
}

/// Settle every duel that has stalled past its deadline. Idempotent: each claim is
/// a conditional status flip, and each payout carries the same on-chain reference
/// a normal settlement would, so a re-run or a racing request cannot pay twice.
pub async fn run_expiry_sweep_inner(state: &AppState) -> serde_json::Value {
    let rows: Vec<StalledDuel> = sqlx::query_as(
        "SELECT id, mode, status, challenger_wallet, opponent_wallet, stake_g,
                challenger_score, opponent_score, created_at, accepted_at
         FROM duels WHERE status IN ('open', 'accepted')
         ORDER BY created_at",
    )
    .fetch_all(&state.db).await.unwrap_or_default();

    let now = Utc::now();
    let mut live: Option<Option<std::collections::HashSet<Uuid>>> = None;
    let (mut refunded, mut forfeited, mut voided, mut resolved, mut skipped) = (0, 0, 0, 0, 0);

    for d in rows {
        if refunded + forfeited + voided + resolved >= SWEEP_BATCH { break; }
        let Some(outcome) = expiry_outcome(
            &d.mode, &d.status, d.created_at, d.accepted_at, d.challenger_score, d.opponent_score, now,
        ) else { continue };

        match outcome {
            ExpiryOutcome::RefundChallenger => {
                let claimed = sqlx::query(
                    "UPDATE duels SET status = 'cancelled', resolved_at = now() WHERE id = $1 AND status = 'open'",
                ).bind(d.id).execute(&state.db).await;
                if claimed.map(|r| r.rows_affected()).unwrap_or(0) != 1 { continue; }
                // settle_cancel's payout already puts the refund in the bell/push
                // (the "duel_refund" ledger category) — no separate notify() here,
                // or the challenger would see the same refund twice.
                // Nobody accepted: refunded less the no-result fee.
                let back = after_fee(d.stake_g, no_result_fee_bps());
                let tx = if back > 0 {
                    payout(state, &d.challenger_wallet, back, &format!("duel:{}:cancel", d.id), "duel_refund").await
                } else { None };
                tracing::info!("duel {} expired unaccepted — refunded {} G$ to {} (tx {:?})", d.id, d.stake_g, d.challenger_wallet, tx);
                refunded += 1;
            }
            ExpiryOutcome::Resolve => {
                let _ = resolve_if_complete(state, d.id).await;
                resolved += 1;
            }
            ExpiryOutcome::Forfeit(side) => {
                let Some(opponent) = d.opponent_wallet.clone() else { continue };
                let (winner, loser) = match side {
                    Side::Challenger => (d.challenger_wallet.clone(), opponent),
                    Side::Opponent => (opponent, d.challenger_wallet.clone()),
                };
                // Conditional on the scores being exactly what we judged, so a score
                // that lands between the read and here cannot be overruled.
                let claimed = sqlx::query(
                    "UPDATE duels SET status = 'resolved', resolved_at = now(), winner_wallet = $2
                     WHERE id = $1 AND status = 'accepted'
                       AND challenger_score IS NOT DISTINCT FROM $3 AND opponent_score IS NOT DISTINCT FROM $4",
                )
                .bind(d.id).bind(&winner).bind(d.challenger_score).bind(d.opponent_score)
                .execute(&state.db).await;
                if claimed.map(|r| r.rows_affected()).unwrap_or(0) != 1 { continue; }
                if d.mode != "face_off" { record_duel_result(state, d.id, &winner, &loser).await; }
                record_duel_entry(state, d.id, &loser, "duel_lost").await;
                let tx = settle_win(state, d.id, &winner, d.stake_g).await;
                let _ = sqlx::query("UPDATE duels SET payout_tx = $1 WHERE id = $2")
                    .bind(&tx).bind(d.id).execute(&state.db).await;
                tracing::info!("duel {} forfeited by {} (no score) — {} paid {} G$ (tx {:?})", d.id, loser, winner, winner_payout(d.stake_g), tx);
                // The winner's payout already notifies them via the ledger (the
                // "duel_payout" category) — only the loser, who gets no payout,
                // needs an explicit notify() here.
                notify(state, loser, "duel",
                    format!("Your duel run was never submitted, so the {} G$ duel went to your opponent", d.stake_g), "/duels");
                forfeited += 1;
            }
            ExpiryOutcome::RefundBoth => {
                let Some(opponent) = d.opponent_wallet.clone() else { continue };
                if d.mode == "face_off" {
                    if live.is_none() { live = Some(live_face_off_ids(state).await); }
                    match live.as_ref().and_then(|l| l.as_ref()) {
                        Some(ids) if !ids.contains(&d.id) => {}
                        _ => { skipped += 1; continue; }
                    }
                    // Same path as the admin void: a draw, both stakes back, no cut.
                    if resolve_live_duel(state, d.id, None, true).await.is_err() { continue; }
                } else {
                    let claimed = sqlx::query(
                        "UPDATE duels SET status = 'resolved', resolved_at = now()
                         WHERE id = $1 AND status = 'accepted' AND challenger_score IS NULL AND opponent_score IS NULL",
                    ).bind(d.id).execute(&state.db).await;
                    if claimed.map(|r| r.rows_affected()).unwrap_or(0) != 1 { continue; }
                    let txs = settle_draw(state, d.id, &d.challenger_wallet, &opponent, d.stake_g, true).await;
                    tracing::info!("duel {} expired with no scores — both refunded {} G$ (txs {:?})", d.id, d.stake_g, txs);
                }
                // Both sides' refunds already notify via the ledger ("duel_refund"),
                // whether paid directly above or by resolve_live_duel's settle_draw —
                // no separate notify() here, or each side sees the refund twice.
                voided += 1;
            }
        }
    }

    json!({
        "refunded_open": refunded, "forfeited": forfeited, "voided_unplayed": voided,
        "resolved_stuck": resolved, "skipped_live": skipped,
    })
}

#[cfg(test)]
mod tests {

    #[test]
    fn no_result_keeps_ten_percent() {
        assert_eq!(after_fee(100, 1000), 90);
        assert_eq!(after_fee(1_000, 1000), 900);
        assert_eq!(after_fee(105, 1000), 95); // 10.5 kept rounds down to 10
        assert_eq!(after_fee(0, 1000), 0);
        assert_eq!(after_fee(100, 0), 100); // admin void: full refund
    }

    #[test]
    fn closing_your_own_duel_refunds_half() {
        assert_eq!(cancel_refund(100), 50);
        assert_eq!(cancel_refund(1_000), 500);
        assert_eq!(cancel_refund(101), 51); // the fee rounds down, in the player's favour
        assert_eq!(cancel_refund(0), 0);
    }

    use super::*;

    #[test]
    fn winner_takes_the_pot_minus_the_house_cut() {
        // Two 1000 G$ stakes = 2000 pot, 0.5% (10 G$) stays in the pool.
        assert_eq!(winner_payout(1000), 1990);
        // Two 50k stakes = 100k pot, 500 G$ retained.
        assert_eq!(winner_payout(50_000), 99_500);
    }

    #[test]
    fn the_house_cut_is_a_real_sink_at_every_stake() {
        // The property that actually matters: less leaves the pool than entered
        // it, at EVERY legal stake. At 0.5% the cut is small enough that integer
        // rounding could plausibly erase it, which would quietly turn duels into
        // a zero-sink feature — so this asserts the invariant rather than a
        // formula, and sweeps the whole legal range instead of a few examples.
        for stake in (MIN_STAKE_G..=MAX_STAKE_G).step_by(97) {
            let pot = (stake as u64) * 2;
            assert!(
                winner_payout(stake) < pot,
                "stake {} pays out {} from a pot of {} — no cut retained",
                stake, winner_payout(stake), pot,
            );
        }
    }

    #[test]
    fn every_offered_tier_is_a_legal_stake() {
        // The ladder is what both the UI and the validator read, so a tier that
        // the validator would reject would be an amount players can pick and then
        // be refused — after they have already been shown it as an option.
        for tier in STAKE_TIERS {
            assert!(STAKE_TIERS.contains(&tier));
            assert!(tier >= MIN_STAKE_G && tier <= MAX_STAKE_G);
        }
        // Ascending, so the UI can render it in order without sorting.
        let mut sorted = STAKE_TIERS;
        sorted.sort_unstable();
        assert_eq!(sorted, STAKE_TIERS, "stake tiers must stay in ascending order");
    }

    fn at(h: i64) -> DateTime<Utc> {
        DateTime::<Utc>::from_timestamp(1_800_000_000, 0).unwrap() + chrono::Duration::hours(h)
    }

    #[test]
    fn an_open_challenge_is_refunded_only_once_stale() {
        assert_eq!(expiry_outcome("face_off", "open", at(0), None, None, None, at(71)), None);
        assert_eq!(expiry_outcome("face_off", "open", at(0), None, None, None, at(72)), Some(ExpiryOutcome::RefundChallenger));
    }

    #[test]
    fn an_open_wave_race_whose_challenger_never_scored_is_refunded_after_the_run() {
        assert_eq!(expiry_outcome("wave_race", "open", at(0), None, None, None, at(1)), None);
        assert_eq!(expiry_outcome("wave_race", "open", at(0), None, None, None, at(3)), Some(ExpiryOutcome::RefundChallenger));
        // A challenger who did score keeps waiting for an opponent until the TTL.
        assert_eq!(expiry_outcome("wave_race", "open", at(0), None, Some(900), None, at(3)), None);
    }

    #[test]
    fn a_wave_race_missing_a_score_forfeits_only_after_every_run_is_over() {
        let acc = Some(at(10));
        assert_eq!(expiry_outcome("wave_race", "accepted", at(0), acc, Some(5), None, at(11)), None);
        assert_eq!(expiry_outcome("wave_race", "accepted", at(0), acc, Some(5), None, at(13)), Some(ExpiryOutcome::Forfeit(Side::Challenger)));
        assert_eq!(expiry_outcome("wave_race", "accepted", at(0), acc, None, Some(5), at(13)), Some(ExpiryOutcome::Forfeit(Side::Opponent)));
        assert_eq!(expiry_outcome("wave_race", "accepted", at(0), acc, None, None, at(13)), Some(ExpiryOutcome::RefundBoth));
        assert_eq!(expiry_outcome("wave_race", "accepted", at(0), acc, Some(5), Some(6), at(10)), Some(ExpiryOutcome::Resolve));
    }

    #[test]
    fn an_unplayed_face_off_is_voided_after_its_ttl() {
        assert_eq!(expiry_outcome("face_off", "accepted", at(0), Some(at(1)), None, None, at(24)), None);
        assert_eq!(expiry_outcome("face_off", "accepted", at(0), Some(at(1)), None, None, at(25)), Some(ExpiryOutcome::RefundBoth));
    }

    #[test]
    fn finished_duels_are_never_touched() {
        for status in ["resolved", "cancelled"] {
            assert_eq!(expiry_outcome("wave_race", status, at(0), Some(at(0)), None, None, at(1000)), None);
        }
    }

    #[test]
    fn a_payout_within_the_pool_cap_keeps_its_original_reference() {
        // Duels settled before chunking used the bare ref; changing it would let
        // a replayed resolve pay them a second time.
        assert_eq!(payout_chunks(199, "duel:x:w"), vec![(199, "duel:x:w".to_string())]);
        assert_eq!(payout_chunks(10_000, "duel:x:w"), vec![(10_000, "duel:x:w".to_string())]);
    }

    #[test]
    fn every_tier_pays_out_within_the_pool_cap() {
        // ValorRewardPool reverts any single payout above MAX_REWARD, so a win,
        // draw or cancel at the top tiers used to strand both stakes in the pool.
        for tier in STAKE_TIERS {
            for amount in [winner_payout(tier), tier as u64] {
                let chunks = payout_chunks(amount, "duel:x:w");
                assert!(chunks.iter().all(|(g, _)| *g > 0 && *g <= MAX_REWARD_CHUNK_G), "tier {tier}");
                assert_eq!(chunks.iter().map(|(g, _)| g).sum::<u64>(), amount, "tier {tier}");
                let refs: std::collections::HashSet<_> = chunks.iter().map(|(_, r)| r).collect();
                assert_eq!(refs.len(), chunks.len(), "chunk references must be unique");
            }
        }
        assert_eq!(payout_chunks(winner_payout(50_000), "r").len(), 10);
    }

    #[test]
    fn the_minimum_stake_still_retains_a_cut() {
        // The smallest pot is where rounding bites hardest: 200 G$ at 0.5% is 1 G$.
        let pot = (MIN_STAKE_G as u64) * 2;
        assert_eq!(winner_payout(MIN_STAKE_G), 199);
        assert_eq!(pot - winner_payout(MIN_STAKE_G), 1);
    }

    #[test]
    fn a_score_no_run_could_produce_is_rejected() {
        // Instant submit — the cheapest forgery.
        assert!(validate_score(50_000, 0.2).is_err());
        // Plausible rate, but the run is too short to be a real one.
        assert!(validate_score(100, 1.0).is_err());
        // Faster than the sim can physically award points.
        assert!(validate_score(1_000_000, 60.0).is_err());
        // A stale token is not a score.
        assert!(validate_score(100, MAX_RUN_SECS + 1.0).is_err());
        assert!(validate_score(-1, 60.0).is_err());
    }

    #[test]
    fn an_ordinary_run_is_accepted() {
        assert!(validate_score(4_000, 120.0).is_ok());
        assert!(validate_score(0, 30.0).is_ok(), "scoring zero is a legitimate result");
    }

    #[test]
    fn a_free_duel_request_needs_no_permit_and_a_staked_one_keeps_it() {
        let free: CreateRequest = serde_json::from_str(r#"{"wallet":"0xabc","stake_g":0,"mode":"face_off"}"#).unwrap();
        assert!(free.permit.is_none());
        assert!(is_free(free.stake_g));
        let staked: CreateRequest = serde_json::from_str(
            r#"{"wallet":"0xabc","stake_g":500,"deadline":9,"v":27,"r":"0x01","s":"0x02"}"#,
        ).unwrap();
        assert_eq!(staked.permit.map(|p| p.deadline), Some(9));
        let accept: AcceptRequest = serde_json::from_str(r#"{"wallet":"0xabc"}"#).unwrap();
        assert!(accept.permit.is_none());
    }

    #[test]
    fn a_free_duel_pays_nothing_and_notifications_link_to_the_duel() {
        assert_eq!(winner_payout(FREE_STAKE_G), 0);
        let id = Uuid::nil();
        assert_eq!(duel_link("face_off", id), format!("/faceoff?duel={id}"));
        assert_eq!(duel_link("wave_race", id), format!("/duels?duel={id}"));
        assert_eq!(duel_phrase("face_off", 0), "a free Face-Off");
        assert_eq!(duel_phrase("wave_race", 500), "a 500 G$ duel");
    }
}
