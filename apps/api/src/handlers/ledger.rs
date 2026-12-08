use actix_web::{web, HttpRequest, HttpResponse};
use ethers::types::{Address, U256};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::str::FromStr;

use crate::services::chain_id::ChainId;
use crate::utils::{is_valid_wallet, normalize_wallet};
use crate::AppState;

/// Records one row in the ledger. Best-effort — a failed insert here must
/// never roll back or fail the caller's real on-chain/DB work that already
/// happened, so errors are logged and swallowed like the rest of this codebase's
/// background chain-write call sites.
///
/// `chain` is REQUIRED rather than defaulted. The column has a SQL default of
/// Celo so historical rows backfill correctly, but relying on that default for
/// new writes is how a payout on some future chain ends up silently counted as
/// Celo volume. Making the compiler ask is cheap; auditing a mislabelled ledger
/// after the fact is not. See services::chain_id.
pub async fn insert_ledger_entry(
    db: &sqlx::PgPool,
    wallet: &str,
    category: &str,
    amount: Decimal,
    tx_hash: Option<&str>,
    counterparty: Option<&str>,
    chain: ChainId,
) {
    let result = sqlx::query(
        "INSERT INTO g_ledger (wallet_address, category, amount, tx_hash, counterparty, chain_id)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(wallet)
    .bind(category)
    .bind(amount)
    .bind(tx_hash)
    .bind(counterparty)
    .bind(chain.as_i32())
    .execute(db)
    .await;

    if let Err(e) = result {
        tracing::error!("Failed to record g_ledger entry ({} {} {}): {}", wallet, category, amount, e);
        return;
    }
    // Every G$ movement passes through here, so this one hook is what puts money
    // received and completed transactions in the notification bell.
    crate::services::notifications::record_for_ledger(db, wallet, category, amount, tx_hash, counterparty).await;
}

// ── Withdrawal fee ─────────────────────────────────────────────────────────────
//
// A cut of every transfer-out. Unlike every other G$ sink in the app (shop spend,
// duel stakes, re-arm) this one does NOT go to the reward pool — it goes to a
// treasury address, so it leaves the reward economy entirely instead of being
// recycled back into payouts.
//
// The rate lives here rather than in an env var alone because an unset env var
// would silently mean "no fee", and a fee that quietly stops being charged is
// the kind of thing nobody notices for a month. The env vars override; the
// constants are the working default.

/// Withdrawal fee in basis points (2000 = 20%).
fn withdraw_fee_bps() -> u64 {
    std::env::var("WITHDRAW_FEE_BPS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(2000)
        .min(10_000)
}

/// Treasury address the withdrawal fee is paid to. NOT the reward pool.
const WITHDRAW_FEE_ADDRESS: &str = "0x84A3D9F71DcF0D05841cDBdEAE24a7A6e05A582D";

fn withdraw_fee_address() -> String {
    std::env::var("WITHDRAW_FEE_ADDRESS").unwrap_or_else(|_| WITHDRAW_FEE_ADDRESS.to_string())
}

/// Split a gross withdrawal into (net to destination, fee). Pure, so the policy
/// is testable and so the UI's preview and the chain call cannot disagree: both
/// derive from this one rule.
///
/// Rounds the fee DOWN, so rounding dust always favours the player.
fn split_fee(gross: U256, bps: u64) -> (U256, U256) {
    if bps == 0 {
        return (gross, U256::zero());
    }
    let fee = gross * U256::from(bps) / U256::from(10_000u64);
    (gross - fee, fee)
}

/// Like `split_fee`, for a wallet holding a fee discount: the first `cap` of the
/// gross pays `discount_bps`, the rest pays `standard_bps`. Returns
/// (net, fee, discounted) where `discounted` is how much of the gross used the
/// allowance, which the caller must then draw down.
///
/// A discount can only ever LOWER the fee. If the standard rate is later cut to
/// or below the discount rate, the discount stops applying and uses no allowance,
/// so a winner is never charged more than everyone else.
fn split_fee_discounted(gross: U256, standard_bps: u64, discount_bps: u64, cap: U256) -> (U256, U256, U256) {
    if discount_bps >= standard_bps {
        let (net, fee) = split_fee(gross, standard_bps);
        return (net, fee, U256::zero());
    }
    let discounted = gross.min(cap);
    let (_, fee_discounted) = split_fee(discounted, discount_bps);
    let (_, fee_standard) = split_fee(gross - discounted, standard_bps);
    let fee = fee_discounted + fee_standard;
    (gross - fee, fee, discounted)
}

/// (discount rate in bps, allowance left in wei) for a wallet, if it has one.
/// A failed lookup returns None, so the player pays the standard fee: the safe
/// direction for the economy, and logged so a broken table does not go unnoticed.
async fn fee_discount_for(db: &sqlx::PgPool, wallet: &str) -> Option<(u64, U256)> {
    let row: Result<Option<(i32, String)>, _> = sqlx::query_as(
        "SELECT bps, remaining_wei::text FROM withdraw_fee_discounts
         WHERE wallet_address = $1 AND remaining_wei > 0",
    )
    .bind(wallet)
    .fetch_optional(db)
    .await;
    match row {
        Ok(Some((bps, remaining))) => Some((bps.max(0) as u64, U256::from_dec_str(&remaining).ok()?)),
        Ok(None) => None,
        Err(e) => {
            tracing::warn!("withdraw fee discount lookup failed for {}: {}", wallet, e);
            None
        }
    }
}

/// Take `amount` wei out of a wallet's discount allowance. Conditional on there
/// being enough left, so two transfers racing for the same allowance cannot both
/// get it. Returns false if it could not be reserved.
async fn reserve_fee_discount(db: &sqlx::PgPool, wallet: &str, amount: U256) -> bool {
    sqlx::query(
        "UPDATE withdraw_fee_discounts SET remaining_wei = remaining_wei - $2::numeric
         WHERE wallet_address = $1 AND remaining_wei >= $2::numeric",
    )
    .bind(wallet)
    .bind(amount.to_string())
    .execute(db)
    .await
    .map(|r| r.rows_affected() == 1)
    .unwrap_or(false)
}

/// Give back an allowance reserved for a transfer that then failed on-chain.
async fn release_fee_discount(db: &sqlx::PgPool, wallet: &str, amount: U256) {
    let r = sqlx::query(
        "UPDATE withdraw_fee_discounts SET remaining_wei = remaining_wei + $2::numeric
         WHERE wallet_address = $1",
    )
    .bind(wallet)
    .bind(amount.to_string())
    .execute(db)
    .await;
    if let Err(e) = r {
        tracing::error!("could not release fee discount of {} wei for {}: {}", amount, wallet, e);
    }
}

// ── GET /withdraw-fee ──────────────────────────────────────────────────────────
// Public. The UI reads the rate from here rather than hardcoding it, so the
// number a player is shown before signing is the number the server will actually
// charge — a hardcoded copy would drift the first time the rate changed.
//
// With `?wallet=0x…` it also reports that wallet's fee discount, if it has one,
// so the preview a winner sees matches what transfer-out will charge them.
#[derive(Deserialize)]
pub struct WithdrawFeeQuery {
    pub wallet: Option<String>,
}

pub async fn get_withdraw_fee(
    state: web::Data<AppState>,
    query: web::Query<WithdrawFeeQuery>,
) -> HttpResponse {
    let standard = withdraw_fee_bps();
    let discount = match query.wallet.as_deref().filter(|w| is_valid_wallet(w)) {
        Some(w) => fee_discount_for(&state.db, &normalize_wallet(w))
            .await
            .filter(|(bps, _)| *bps < standard)
            .map(|(bps, remaining)| {
                json!({
                    "bps":         bps,
                    "percent":     bps as f64 / 100.0,
                    "remaining_g": wei_to_g(remaining).to_string().parse::<f64>().unwrap_or(0.0),
                })
            }),
        None => None,
    };
    HttpResponse::Ok().json(json!({
        "bps":     standard,
        "percent": standard as f64 / 100.0,
        "address": withdraw_fee_address(),
        "discount": discount,
    }))
}

// ── GET /relay-address ─────────────────────────────────────────────────────────
// Public (addresses aren't secret) — the frontend needs this as the `spender`
// in the EIP-2612 permit it signs for a transfer-out.
pub async fn get_relay_address(state: web::Data<AppState>) -> HttpResponse {
    match state.chain.as_ref() {
        // Once player payments are live the permit's spender is the main reward pool:
        // the player's own wallet then makes the payment through it (services/payments.rs),
        // with the relay's payFor as the fallback. `kind` tells the app which path it's on.
        Some(chain) => HttpResponse::Ok().json(json!({
            "address": format!("{:?}", chain.payment_spender()),
            "kind": if chain.payments_live() { "pool" } else { "relay" },
        })),
        None => HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"})),
    }
}

// ── GET /pools ────────────────────────────────────────────────────────────────
// Which reward pools this server is ACTUALLY using. Contract addresses are public
// on-chain, so nothing sensitive is exposed — and without this the only way to know
// whether ENDLESS_REWARD_POOL_CONTRACT is set is to read the host's env vars.
//
// `endless_dedicated: false` is the one to watch: it means Endless is falling back to
// the shared pool and is spending the same G$ that funds season prizes and bounties.
pub async fn get_pools(state: web::Data<AppState>) -> HttpResponse {
    let Some(chain) = state.chain.as_ref() else {
        return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"}));
    };
    let dedicated = chain.dedicated_endless_pool_address();
    HttpResponse::Ok().json(json!({
        "reward_pool":       chain.reward_pool_address().map(|a| format!("{:?}", a)),
        "endless_pool":      chain.endless_pool_address().map(|a| format!("{:?}", a)),
        "endless_dedicated": dedicated.is_some(),
        "note": if dedicated.is_some() {
            "Endless pays from its own pool."
        } else {
            "ENDLESS_REWARD_POOL_CONTRACT is UNSET — Endless is paying from the shared reward pool, which also funds season prizes."
        },
    }))
}

pub(crate) fn wei_to_g(amount: U256) -> Decimal {
    Decimal::from_str(&amount.to_string()).unwrap_or(Decimal::ZERO) / Decimal::from(10u64.pow(18))
}

// ── GET /players/:wallet/ledger-summary ───────────────────────────────────────
#[derive(Serialize)]
pub struct LedgerSummary {
    #[serde(with = "rust_decimal::serde::float")]
    pub ubi_earned: Decimal,
    #[serde(with = "rust_decimal::serde::float")]
    pub gameplay_earned: Decimal,
    #[serde(with = "rust_decimal::serde::float")]
    pub marketplace_spent: Decimal,
    #[serde(with = "rust_decimal::serde::float")]
    pub transferred_out: Decimal,
    /// G$ this player has earned but whose on-chain transfer hasn't settled yet.
    /// The ledger above only counts money that actually landed, so without this a
    /// player told "+500 G$" at rank-up sees nothing here until the payout confirms
    /// (and up to a reconcile sweep later, if the first attempt failed) — which reads
    /// as the game losing their money. Surfacing it as pending is the honest answer.
    #[serde(with = "rust_decimal::serde::float")]
    pub pending_payout: Decimal,
}

pub async fn get_ledger_summary(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    let row: Option<(Decimal, Decimal, Decimal, Decimal)> = sqlx::query_as(
        "SELECT
            COALESCE(SUM(amount) FILTER (WHERE category = 'ubi_claim'), 0),
            COALESCE(SUM(amount) FILTER (WHERE category = 'battle_reward'), 0),
            COALESCE(SUM(amount) FILTER (WHERE category IN ('marketplace_purchase', 'supply_purchase')), 0),
            COALESCE(SUM(amount) FILTER (WHERE category = 'transfer_out'), 0)
         FROM g_ledger WHERE wallet_address = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    let (ubi_earned, gameplay_earned, marketplace_spent, transferred_out) =
        row.unwrap_or((Decimal::ZERO, Decimal::ZERO, Decimal::ZERO, Decimal::ZERO));

    // Claimed-but-unsettled payouts from both rails. Anything not yet 'paid' is money
    // owed: 'pending' is in flight (or abandoned and awaiting the sweep), 'failed' is
    // waiting on a retry. Both are re-attempted until they land, so both are pending
    // from the player's point of view.
    let pending_payout: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount), 0)::numeric FROM (
            SELECT amount FROM first_clear_bounties WHERE wallet_address = $1 AND status <> 'paid'
            UNION ALL
            SELECT amount FROM rank_up_rewards     WHERE wallet_address = $1 AND status <> 'paid'
         ) AS unsettled",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .unwrap_or(Decimal::ZERO);

    HttpResponse::Ok().json(LedgerSummary {
        ubi_earned,
        gameplay_earned,
        marketplace_spent,
        transferred_out,
        pending_payout,
    })
}

// ── POST /players/:wallet/daily-claim ─────────────────────────────────────────
// (body extension only — the claim-cooldown logic itself lives in players.rs::daily_claim)
#[derive(Deserialize)]
pub struct DailyClaimLedgerBody {
    pub amount: Option<String>,
    pub tx_hash: Option<String>,
}

pub async fn record_ubi_claim(db: &sqlx::PgPool, wallet: &str, body: &DailyClaimLedgerBody) {
    let Some(amount_str) = body.amount.as_deref() else { return };
    let Ok(amount) = Decimal::from_str(amount_str) else { return };
    if amount <= Decimal::ZERO {
        return;
    }
    // GoodDollar's UBI is a Celo protocol claim by definition — it exists nowhere else.
    insert_ledger_entry(db, wallet, "ubi_claim", amount, body.tx_hash.as_deref(), None, ChainId::Celo).await;
}

// ── POST /players/:wallet/transfer ────────────────────────────────────────────
// Transfers G$ out to any destination wallet. The player signs an EIP-2612
// permit off-chain granting the backend's hot wallet a one-time allowance for
// the exact amount they signed; this endpoint just relays that permit +
// transferFrom on-chain (Valor never custodies G$ — see chain.rs::transfer_g_for).
#[derive(Deserialize)]
pub struct TransferRequest {
    pub to: String,
    pub amount_wei: String,
    pub deadline: u64,
    pub v: u8,
    pub r: String,
    pub s: String,
    /// Player payments (services/payments.rs): the key from the quote, and the hash
    /// if the player's own wallet already sent the withdrawal.
    #[serde(default)]
    pub pay_key: Option<String>,
    #[serde(default)]
    pub tx_hash: Option<String>,
}

#[derive(Deserialize)]
pub struct QuoteQuery {
    pub amount_wei: String,
}

// ── GET /players/:wallet/transfer/quote?amount_wei= ──────────────────────────
// The exact split a withdrawal of `amount_wei` (gross) would use right now: what the
// destination gets, the fee, and where the fee goes. The player's own wallet sends
// exactly this through the pool, so the server can verify it to the wei.
pub async fn transfer_quote(
    state: web::Data<AppState>,
    path: web::Path<String>,
    q: web::Query<QuoteQuery>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    let amount: U256 = match U256::from_dec_str(&q.amount_wei) {
        Ok(a) if !a.is_zero() => a,
        _ => return HttpResponse::BadRequest().json(json!({"error": "Invalid amount"})),
    };
    let bps = withdraw_fee_bps();
    let (net, fee, discounted) = match fee_discount_for(&state.db, &wallet).await {
        Some((discount_bps, remaining)) => split_fee_discounted(amount, bps, discount_bps, remaining),
        None => { let (n, f) = split_fee(amount, bps); (n, f, U256::zero()) }
    };
    HttpResponse::Ok().json(json!({
        "net_wei": net.to_string(), "fee_wei": fee.to_string(), "fee_to": withdraw_fee_address(),
        "discounted_wei": discounted.to_string(),
        "pay_key": uuid::Uuid::new_v4().simple().to_string(),
        "spender": state.chain.as_ref().map(|c| format!("{:?}", c.payment_spender())),
        "pool_payments": state.chain.as_ref().map(|c| c.payments_live()).unwrap_or(false),
    }))
}

pub async fn transfer_out(
    state: web::Data<AppState>,
    path: web::Path<String>,
    body: web::Json<TransferRequest>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());

    if !is_valid_wallet(&body.to) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid destination address"}));
    }

    let from: Address = match wallet.parse() {
        Ok(a) => a,
        Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"})),
    };
    let to: Address = body.to.parse().expect("validated by is_valid_wallet above");

    // The G$ SuperToken refuses transfers to its own address, so a payout to it
    // always reverts. Reject it before any permit is relayed.
    let token_addr = std::env::var("G_TOKEN_CONTRACT")
        .unwrap_or_else(|_| crate::services::chain::DEFAULT_G_TOKEN.to_string());
    if token_addr.parse::<Address>().map_or(false, |t| t == to) {
        return HttpResponse::BadRequest().json(json!({
            "error": "That is the G$ token contract address, not a wallet. Enter the wallet address you want to send to."
        }));
    }

    let amount: U256 = match U256::from_dec_str(&body.amount_wei) {
        Ok(a) if !a.is_zero() => a,
        _ => return HttpResponse::BadRequest().json(json!({"error": "Invalid amount"})),
    };

    let chain = match state.chain.as_ref() {
        Some(c) => c,
        None => {
            return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"}))
        }
    };

    // `amount` is the GROSS the player signed for — the full sum leaving their
    // wallet. The fee comes out of it, so the destination receives `net`. Charging
    // the fee ON TOP would need a permit larger than the amount they were shown,
    // which is exactly the sort of surprise a withdrawal fee must not spring.
    let bps = withdraw_fee_bps();
    // A wallet with a fee discount (the Break Out Lautech winners) pays the lower
    // rate on the part of this withdrawal that fits in its remaining allowance.
    let (mut net, mut fee, mut discounted) = match fee_discount_for(&state.db, &wallet).await {
        Some((discount_bps, remaining)) => split_fee_discounted(amount, bps, discount_bps, remaining),
        None => {
            let (n, f) = split_fee(amount, bps);
            (n, f, U256::zero())
        }
    };
    if net.is_zero() {
        return HttpResponse::BadRequest()
            .json(json!({"error": "Amount too small after the withdrawal fee"}));
    }

    let fee_to: Address = match withdraw_fee_address().parse() {
        Ok(a) => a,
        Err(_) => {
            tracing::error!("WITHDRAW_FEE_ADDRESS is not a valid address — refusing to transfer");
            return HttpResponse::ServiceUnavailable()
                .json(json!({"error": "Withdrawal temporarily unavailable"}));
        }
    };

    // Player payments: the withdrawal goes through the pool from the player's own
    // wallet (verified to the wei), or the relay's payFor with the same signature.
    if chain.payments_live() {
        let player_sent = body.tx_hash.is_some();
        if !player_sent && !chain.relay_can_pay().await {
            return HttpResponse::ServiceUnavailable().json(json!({
                "error": "Valor can't send transactions right now — our relay is out of gas. \
                          Your G$ has not been touched. This is on us, not your wallet; try again shortly.",
                "code": crate::services::chain::RELAY_OUT_OF_GAS,
            }));
        }
        if !discounted.is_zero() && !reserve_fee_discount(&state.db, &wallet, discounted).await {
            let (n, f) = split_fee(amount, bps);
            net = n; fee = f; discounted = U256::zero();
        }
        let key = body.pay_key.clone().filter(|k| crate::services::payments::valid_key(k))
            .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        let signed = crate::services::payments::Permit { value: amount, deadline: body.deadline, v: body.v, r: &body.r, s: &body.s };
        let taken = crate::services::payments::take(
            &state.db, chain, "withdraw", &wallet, &key, to, net, fee_to, fee, body.tx_hash.as_deref(), &signed,
        ).await;
        let taken = match (taken, body.tx_hash.as_deref()) {
            (Ok(h), _) => Ok(h),
            // The player's own withdrawal already moved their G$ but with a split that
            // no longer matches (their fee discount changed in between). The money has
            // left their wallet, so record it rather than pretend it didn't happen.
            (Err(e), Some(h)) if e.contains("not this payment") => {
                tracing::warn!("withdrawal {} for {} landed with a different split than the server's; recording it", h, wallet);
                Ok(h.trim().to_lowercase())
            }
            (Err(e), _) => Err(e),
        };
        match taken {
            Ok(h) => return finish_transfer_out(&state, &wallet, &body.to, h, net, fee, bps, discounted).await,
            Err(e) => {
                if !discounted.is_zero() { release_fee_discount(&state.db, &wallet, discounted).await; }
                tracing::warn!("transfer-out payment failed for {}: {}", wallet, e);
                return HttpResponse::BadRequest().json(json!({"error": e}));
            }
        }
    }

    // Check the tank BEFORE spending the player's signature. A permit is
    // single-use per nonce, so submitting one we cannot pay for burns their
    // signature and leaves them to sign again for no reason.
    if !chain.relay_can_pay().await {
        tracing::error!("RELAY OUT OF GAS — refusing transfer for {} before taking the signature", wallet);
        return HttpResponse::ServiceUnavailable().json(json!({
            "error": "Valor can't send transactions right now — our relay is out of gas. \
                      Your G$ has not been touched. This is on us, not your wallet; try again shortly.",
            "code": crate::services::chain::RELAY_OUT_OF_GAS,
        }));
    }

    // Reserve the discounted part only now, after every early return above, so a
    // refused request never touches the allowance. If the reservation is lost to
    // a concurrent transfer, fall back to the standard fee instead of failing.
    if !discounted.is_zero() && !reserve_fee_discount(&state.db, &wallet, discounted).await {
        let (n, f) = split_fee(amount, bps);
        net = n;
        fee = f;
        discounted = U256::zero();
    }

    let hash = match chain
        .transfer_g_with_fee(from, to, net, fee_to, fee, body.deadline, body.v, &body.r, &body.s)
        .await
    {
        Ok(h) => h,
        Err(e) => {
            // The transfer did not happen, so the allowance it reserved was not used.
            if !discounted.is_zero() {
                release_fee_discount(&state.db, &wallet, discounted).await;
            }
            tracing::warn!("transfer-out failed for {}: {}", wallet, e);
            // A relay fuel failure is OURS. Saying "signature invalid" here sent
            // players to re-sign something that could never succeed.
            if crate::services::chain::is_out_of_gas(&e) {
                return HttpResponse::ServiceUnavailable().json(json!({
                    "error": "Valor's relay ran out of gas mid-transfer. Your G$ has not been \
                              touched — this is on us, not your wallet.",
                    "code": crate::services::chain::RELAY_OUT_OF_GAS,
                }));
            }
            return HttpResponse::BadRequest().json(json!({"error": e}));
        }
    };
    let hash_str = format!("{:?}", hash);
    finish_transfer_out(&state, &wallet, &body.to, hash_str, net, fee, bps, discounted).await
}

/// Ledger + response for a completed withdrawal, whichever path sent it.
#[allow(clippy::too_many_arguments)]
async fn finish_transfer_out(
    state: &web::Data<AppState>, wallet: &str, dest: &str, hash_str: String,
    net: U256, fee: U256, bps: u64, discounted: U256,
) -> HttpResponse {
    let wallet = wallet.to_string();
    // Two rows, because they are two different facts: what the player sent out,
    // and what we took. Recording only the gross would make the fee invisible in
    // the very ledger a player checks when the number looks wrong.
    insert_ledger_entry(
        &state.db,
        &wallet,
        "transfer_out",
        wei_to_g(net),
        Some(&hash_str),
        Some(&normalize_wallet(dest)),
        ChainId::Celo,
    )
    .await;
    if !fee.is_zero() {
        insert_ledger_entry(
            &state.db,
            &wallet,
            "withdraw_fee",
            wei_to_g(fee),
            Some(&hash_str),
            Some(&normalize_wallet(&withdraw_fee_address())),
            ChainId::Celo,
        )
        .await;
    }

    tracing::info!(
        "Transfer-out confirmed: {} -> {} net={} fee={} ({} bps, {} wei at the discount rate) tx={}",
        wallet, dest, net, fee, bps, discounted, hash_str,
    );

    HttpResponse::Ok().json(json!({
        "success":       true,
        "tx_hash":       hash_str,
        "sent_g":        wei_to_g(net),
        "fee_g":         wei_to_g(fee),
        "fee_bps":       bps,
        "discounted_g":  wei_to_g(discounted),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn g(n: u64) -> U256 {
        U256::from(n) * U256::exp10(18)
    }

    #[test]
    fn twenty_percent_is_taken_from_the_gross() {
        let (net, fee) = split_fee(g(1_000), 2000);
        assert_eq!(net, g(800));
        assert_eq!(fee, g(200));
        assert_eq!(net + fee, g(1_000), "the split must never mint or burn G$");
    }

    #[test]
    fn zero_bps_disables_the_fee() {
        let (net, fee) = split_fee(g(1_000), 0);
        assert_eq!(net, g(1_000));
        assert!(fee.is_zero());
    }

    #[test]
    fn discount_covers_the_whole_withdrawal_when_the_allowance_is_big_enough() {
        // 1,000 G$ at 10% against a 20% standard fee, 5,000 G$ of allowance.
        let (net, fee, discounted) = split_fee_discounted(g(1_000), 2000, 1000, g(5_000));
        assert_eq!(fee, g(100));
        assert_eq!(net, g(900));
        assert_eq!(discounted, g(1_000));
    }

    #[test]
    fn discount_only_covers_what_is_left_of_the_allowance() {
        // 1,000 G$ with 400 G$ of allowance: 400 at 10% (40) + 600 at 20% (120).
        let (net, fee, discounted) = split_fee_discounted(g(1_000), 2000, 1000, g(400));
        assert_eq!(fee, g(160));
        assert_eq!(discounted, g(400));
        assert_eq!(net + fee, g(1_000), "the split must never mint or burn G$");
    }

    #[test]
    fn discount_never_raises_the_fee_above_the_standard_rate() {
        // Standard cut to 5%: a 10% discount must not apply and must use no allowance.
        let (net, fee, discounted) = split_fee_discounted(g(1_000), 500, 1000, g(5_000));
        assert_eq!(fee, g(50));
        assert_eq!(net, g(950));
        assert!(discounted.is_zero());
    }

    #[test]
    fn an_empty_allowance_charges_the_standard_fee() {
        let (net, fee, discounted) = split_fee_discounted(g(1_000), 2000, 1000, U256::zero());
        assert_eq!(fee, g(200));
        assert_eq!(net, g(800));
        assert!(discounted.is_zero());
    }

    #[test]
    fn rounding_dust_favours_the_player() {
        // 3 wei at 20% is 0.6 wei of fee — floor it, so the player keeps the dust
        // and the two legs still sum to exactly what they signed for.
        let (net, fee) = split_fee(U256::from(3u64), 2000);
        assert_eq!(fee, U256::zero());
        assert_eq!(net, U256::from(3u64));
    }
}
