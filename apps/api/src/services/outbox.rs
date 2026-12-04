//! Player-sent signed records.
//!
//! GoodData (the GoodBuilders source of truth) counts a player only when their own
//! wallet SENDS a transaction to one of our contracts. The relay used to send every
//! game write, so the relay was the only "user" it saw. Now, once the upgraded
//! contracts are live (`ChainWriter::signed_records_live`), a game write is issued
//! here as a backend-signed record that any wallet may submit:
//!
//!   1. `issue` stores the signed calldata for the player.
//!   2. The web app picks it up (`GET /players/{wallet}/onchain`) and, for a Magic
//!      wallet (silent signing), sends it from the player's own wallet, then reports
//!      the hash. An external wallet asks the relay to send it instead.
//!   3. `settle` (the worker, or the relay request) finalises it: if the record is
//!      already on-chain it is marked landed; otherwise, after the grace period, the
//!      relay sends the very same calldata. A record lands at most once, ever.
//!   4. Once landed, `on_landed` does the bookkeeping the old relay path did
//!      (battle tx rows, the character claim tx, crediting a reward).

use ethers::types::{Address, Bytes, H256};
use serde_json::{json, Value};
use std::str::FromStr;
use uuid::Uuid;

use crate::services::chain::{ChainWriter, SignedKind, SignedTx};

/// How long the player's wallet gets to send a record before the relay sends it.
pub const GRACE_SECS: i64 = 180;
/// A reported player tx that still isn't mined after this long is treated as lost.
const SENT_TIMEOUT_SECS: i64 = 300;
/// Give up relaying after this many failed attempts (then it needs a look).
const MAX_ATTEMPTS: i32 = 10;

fn hex32(b: [u8; 32]) -> String { format!("0x{}", hex::encode(b)) }

/// Grace for a record an external-wallet player signs by tapping the in-app "Sign" banner
/// (their wallet can only be opened from a tap), so they have time to see it and tap.
pub const PLAYER_SENDS_GRACE_SECS: i64 = 15 * 60;

/// How long a winner gets to claim a prize themselves before the relay sends it.
pub const PRIZE_GRACE_SECS: i64 = 24 * 60 * 60;

/// Store a signed record for `wallet` to send. Re-issuing the same record is a no-op.
pub async fn issue(db: &sqlx::PgPool, tx: &SignedTx, wallet: &str, meta: Value) -> bool {
    issue_after(db, tx, wallet, meta, GRACE_SECS).await
}

/// Like `issue`, with its own grace period before the relay may send it.
pub async fn issue_after(db: &sqlx::PgPool, tx: &SignedTx, wallet: &str, meta: Value, grace_secs: i64) -> bool {
    let res = sqlx::query(
        "INSERT INTO onchain_outbox (kind, record_id, wallet, to_addr, data, meta, relay_after)
         VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
         ON CONFLICT (kind, record_id) DO NOTHING",
    )
    .bind(tx.kind.as_str())
    .bind(hex32(tx.id))
    .bind(wallet)
    .bind(format!("{:?}", tx.to))
    .bind(format!("0x{}", hex::encode(&tx.data)))
    .bind(meta)
    .bind(grace_secs as f64)
    .execute(db)
    .await;
    match res {
        Ok(_) => true,
        Err(e) => {
            tracing::error!("outbox issue failed ({} for {}): {}", tx.kind.as_str(), wallet, e);
            false
        }
    }
}

/// A record the player's OWN wallet should send even on an external wallet (MetaMask,
/// WalletConnect), where every send is a prompt: one per run or duel step, so the
/// player counts as active; the per-wave records stay with the relay for them.
/// An AttemptStarted with `mode` (e.g. `run_finish`), keyed by `key` so it lands once.
pub async fn issue_milestone(db: &sqlx::PgPool, chain: &ChainWriter, wallet: &str, key: &str, mode: &str) {
    if !chain.signed_records_live() { return; }
    let Ok(addr) = wallet.parse::<Address>() else { return };
    let tx = chain.sign_attempt(ethers::utils::keccak256(key.as_bytes()), addr, mode);
    issue_after(db, &tx, wallet, json!({"player_sends": true}), PLAYER_SENDS_GRACE_SECS).await;
}

/// Is this record still waiting in the outbox? The reward sweeps skip such rows so
/// they never race a player who is about to send it.
pub async fn is_open(db: &sqlx::PgPool, kind: SignedKind, id: [u8; 32]) -> bool {
    sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM onchain_outbox
                       WHERE kind = $1 AND record_id = $2 AND status IN ('issued','player_sent','relaying'))",
    )
    .bind(kind.as_str())
    .bind(hex32(id))
    .fetch_one(db)
    .await
    .unwrap_or(false)
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    kind: String,
    record_id: String,
    wallet: String,
    to_addr: String,
    data: String,
    meta: Value,
    status: String,
    tx_hash: Option<String>,
    attempts: i32,
}

const ROW_COLS: &str = "id, kind, record_id, wallet, to_addr, data, meta, status, tx_hash, attempts";

/// The records a wallet should send now, oldest first.
pub async fn pending_for(db: &sqlx::PgPool, wallet: &str) -> Vec<Value> {
    let rows: Vec<(Uuid, String, String, String, bool)> = sqlx::query_as(
        "SELECT id, kind, to_addr, data,
                -- COALESCE: with no flag the comparison is NULL, not false, and a NULL here
                -- fails the whole read (every player got an empty list on 2026-12-04).
                COALESCE(kind = 'character' OR meta->>'player_sends' = 'true', false) AS player_sends
         FROM onchain_outbox
         WHERE wallet = $1 AND status = 'issued' AND created_at > now() - interval '6 days'
         ORDER BY created_at ASC LIMIT 50",
    )
    .bind(wallet)
    .fetch_all(db)
    .await
    .unwrap_or_else(|e| {
        tracing::error!("outbox: pending list for {} failed: {}", wallet, e);
        Vec::new()
    });
    // `player_sends`: an external wallet sends this one itself (one prompt); every other
    // record it hands to the relay. Magic wallets send all of them, silently.
    rows.into_iter().map(|(id, kind, to, data, ps)| json!({"id": id, "kind": kind, "to": to, "data": data, "player_sends": ps})).collect()
}

/// The player's wallet sent the record; remember its hash. Only the owning wallet
/// can do this, and only while the record is still waiting.
pub async fn mark_player_sent(db: &sqlx::PgPool, id: Uuid, wallet: &str, tx_hash: &str) -> bool {
    sqlx::query(
        "UPDATE onchain_outbox SET status = 'player_sent', tx_hash = $3, sent_at = now()
         WHERE id = $1 AND wallet = $2 AND status = 'issued'",
    )
    .bind(id).bind(wallet).bind(tx_hash)
    .execute(db).await
    .map(|r| r.rows_affected() == 1)
    .unwrap_or(false)
}

/// Does `wallet` have records waiting? Gates the play gas top-up, so the relay only
/// ever funds gas for records that actually need sending.
pub async fn has_open_for(db: &sqlx::PgPool, wallet: &str) -> bool {
    sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM onchain_outbox WHERE wallet = $1 AND status IN ('issued','player_sent'))",
    )
    .bind(wallet).fetch_one(db).await.unwrap_or(false)
}

async fn load(db: &sqlx::PgPool, id: Uuid) -> Option<Row> {
    sqlx::query_as::<_, Row>(&format!("SELECT {} FROM onchain_outbox WHERE id = $1", ROW_COLS))
        .bind(id).fetch_optional(db).await.ok().flatten()
}

/// Settle one record. `relay_now` skips the grace period (the client asked the relay
/// to send it). Returns a short status for logs.
pub async fn settle_id(db: &sqlx::PgPool, chain: &ChainWriter, id: Uuid, relay_now: bool) -> &'static str {
    match load(db, id).await {
        Some(row) => settle(db, chain, row, relay_now).await,
        None => "missing",
    }
}

async fn settle(db: &sqlx::PgPool, chain: &ChainWriter, row: Row, relay_now: bool) -> &'static str {
    if matches!(row.status.as_str(), "landed" | "relayed" | "failed") { return "final"; }
    let Some(kind) = SignedKind::parse(&row.kind) else { return "bad_kind" };
    let Ok(id_bytes) = hex::decode(row.record_id.trim_start_matches("0x")) else { return "bad_id" };
    let Ok(id) = <[u8; 32]>::try_from(id_bytes.as_slice()) else { return "bad_id" };

    // 1. Already on-chain (the player's tx, or an earlier relay)?
    match chain.signed_landed(kind, id).await {
        Ok(true) => {
            // Credit the player's hash only if that tx actually succeeded.
            let player_tx = match row.tx_hash.as_deref().and_then(|h| H256::from_str(h).ok()) {
                Some(h) => matches!(chain.tx_succeeded(h).await, Ok(Some(true))),
                None => false,
            };
            let tx = if player_tx { row.tx_hash.clone() } else { None };
            finalize(db, chain, &row, kind, "landed", if player_tx { Some("player") } else { None }, tx).await;
            return "landed";
        }
        Ok(false) => {}
        Err(e) => {
            tracing::warn!("outbox: landed check failed for {}: {}", row.id, e);
            return "rpc_error";
        }
    }

    // 2. The player reported a tx that may still be on its way: give it time.
    if row.status == "player_sent" && !relay_now {
        if let Some(h) = row.tx_hash.as_deref().and_then(|h| H256::from_str(h).ok()) {
            let fresh: bool = sqlx::query_scalar(
                "SELECT sent_at > now() - make_interval(secs => $2) FROM onchain_outbox WHERE id = $1",
            )
            .bind(row.id).bind(SENT_TIMEOUT_SECS as f64)
            .fetch_one(db).await.unwrap_or(false);
            if fresh && matches!(chain.tx_succeeded(h).await, Ok(None)) {
                return "waiting";
            }
        }
    }

    // 3. Relay it. Claim the row first so the worker and a relay request can't both send.
    let claimed = sqlx::query(
        "UPDATE onchain_outbox SET status = 'relaying', attempts = attempts + 1
         WHERE id = $1 AND status IN ('issued','player_sent')
            OR (id = $1 AND status = 'relaying' AND sent_at < now() - interval '5 minutes')",
    )
    .bind(row.id).execute(db).await.map(|r| r.rows_affected() == 1).unwrap_or(false);
    if !claimed { return "busy"; }
    let _ = sqlx::query("UPDATE onchain_outbox SET sent_at = now() WHERE id = $1").bind(row.id).execute(db).await;

    // A payment's own calldata is the player's `pay` (only they can send it); the
    // relay's fallback for it is `payFor`, stored alongside.
    let relay_data = if kind == SignedKind::Payment {
        row.meta.get("relay_data").and_then(|v| v.as_str()).unwrap_or("").to_string()
    } else { row.data.clone() };
    let (Ok(to), Ok(data)) = (Address::from_str(&row.to_addr), Bytes::from_str(&relay_data)) else {
        let _ = sqlx::query("UPDATE onchain_outbox SET status = 'failed', last_error = 'bad to/data' WHERE id = $1")
            .bind(row.id).execute(db).await;
        return "failed";
    };
    match chain.relay_raw(to, data).await {
        Ok(hash) => {
            finalize(db, chain, &row, kind, "relayed", Some("relay"), Some(hash)).await;
            "relayed"
        }
        Err(e) => {
            // A revert here usually means it landed in the meantime; the next pass sees that.
            let give_up = row.attempts + 1 >= MAX_ATTEMPTS;
            let _ = sqlx::query("UPDATE onchain_outbox SET status = $2, last_error = $3 WHERE id = $1")
                .bind(row.id).bind(if give_up { "failed" } else { "issued" }).bind(&e)
                .execute(db).await;
            tracing::warn!("outbox: relay of {} ({} for {}) failed: {}", row.id, row.kind, row.wallet, e);
            if give_up { "failed" } else { "retry" }
        }
    }
}

async fn finalize(db: &sqlx::PgPool, chain: &ChainWriter, row: &Row, kind: SignedKind, status: &str, sent_by: Option<&str>, tx: Option<String>) {
    // Only the call that actually moves the row to a final state runs the landing
    // hook, so a worker pass and a /sent check racing on one record can't credit twice.
    let moved = sqlx::query(
        "UPDATE onchain_outbox SET status = $2, sent_by = COALESCE($3, sent_by), tx_hash = COALESCE($4, tx_hash), landed_at = now()
         WHERE id = $1 AND status NOT IN ('landed','relayed','failed')",
    )
    .bind(row.id).bind(status).bind(sent_by).bind(&tx)
    .execute(db).await
    .map(|r| r.rows_affected() == 1)
    .unwrap_or(false);
    if !moved { return; }
    if sent_by == Some("player") {
        if let Some(h) = tx.as_deref() { note_player_gas(db, chain, &row.wallet, h).await; }
    }
    on_landed(db, chain, row, kind, tx, sent_by).await;
}

/// Add what a player-sent transaction cost the player to their refund balance.
pub async fn note_player_gas(db: &sqlx::PgPool, chain: &ChainWriter, wallet: &str, tx_hash: &str) {
    let Ok(h) = H256::from_str(tx_hash) else { return };
    let Ok(Some(fee)) = chain.tx_fee(h).await else { return };
    let fee = rust_decimal::Decimal::from(fee.as_u128());
    let _ = sqlx::query(
        "INSERT INTO gas_topups (wallet_address, last_topup_at, total_wei, topup_count, play_spent_wei)
         VALUES ($1, 'epoch', 0, 0, $2)
         ON CONFLICT (wallet_address) DO UPDATE SET play_spent_wei = gas_topups.play_spent_wei + $2",
    )
    .bind(wallet).bind(fee).execute(db).await;
}

/// Refund players the CELO their own records cost them, net of the gas top-ups we
/// already sent, once it adds up to REFUND_MIN_WEI. Keeps Valor gasless for players
/// who hold their own CELO. Returns how many wallets were refunded.
pub async fn refund_gas(db: &sqlx::PgPool, chain: &ChainWriter) -> usize {
    const REFUND_MIN_WEI: u128 = 50_000_000_000_000_000; // 0.05 CELO
    let owed: Vec<(String, rust_decimal::Decimal)> = sqlx::query_as(
        "SELECT wallet_address, play_spent_wei - play_total_wei - play_refunded_wei AS owed
         FROM gas_topups
         WHERE play_spent_wei - play_total_wei - play_refunded_wei >= $1
         ORDER BY owed DESC LIMIT 20",
    )
    .bind(rust_decimal::Decimal::from(REFUND_MIN_WEI))
    .fetch_all(db).await.unwrap_or_default();
    let mut n = 0;
    for (wallet, amount) in owed {
        let (Ok(addr), Some(wei)) = (wallet.parse::<Address>(), amount.trunc().to_string().parse::<u128>().ok()) else { continue };
        // Reserve first, so a crash mid-send can't refund twice.
        let _ = sqlx::query("UPDATE gas_topups SET play_refunded_wei = play_refunded_wei + $2 WHERE wallet_address = $1")
            .bind(&wallet).bind(amount).execute(db).await;
        match chain.send_celo(addr, ethers::types::U256::from(wei)).await {
            Ok(h) => { n += 1; tracing::info!("gas refund: {} wei CELO to {} (tx {:?})", wei, wallet, h); }
            Err(e) => {
                let _ = sqlx::query("UPDATE gas_topups SET play_refunded_wei = play_refunded_wei - $2 WHERE wallet_address = $1")
                    .bind(&wallet).bind(amount).execute(db).await;
                tracing::warn!("gas refund to {} failed: {}", wallet, e);
            }
        }
    }
    n
}

/// The bookkeeping the old relay-only path did once its tx confirmed.
async fn on_landed(db: &sqlx::PgPool, chain: &ChainWriter, row: &Row, kind: SignedKind, tx: Option<String>, sent_by: Option<&str>) {
    let m = &row.meta;
    let s = |k: &str| m.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let n = |k: &str| m.get(k).and_then(|v| v.as_i64());
    match kind {
        SignedKind::Character => {
            let _ = sqlx::query(
                "UPDATE players SET character_claim_tx = COALESCE($1, 'landed') WHERE wallet_address = $2 AND character_claim_tx IS NULL",
            )
            .bind(&tx).bind(&row.wallet).execute(db).await;
        }
        SignedKind::Battle => {
            if let (Some(bid), Some(hash)) = (s("battle_id").and_then(|b| Uuid::parse_str(&b).ok()), tx.as_deref()) {
                crate::handlers::battles::record_battle_chain_tx(db, bid, crate::services::chain_id::ChainId::Celo, hash).await;
            }
        }
        SignedKind::Attempt => {
            if let (Some(run), Some(hash)) = (s("gauntlet_run_id").and_then(|b| Uuid::parse_str(&b).ok()), tx.as_deref()) {
                crate::handlers::gauntlet::record_attempt_chain_tx(db, run, hash).await;
            }
        }
        SignedKind::RankUp => {}
        SignedKind::Payment => {
            // A re-arm paid through the pool (by the player, or the relay's payFor).
            let tx = match tx {
                Some(t) => Some(t),
                None => chain.find_payment_tx(
                    <[u8; 32]>::try_from(hex::decode(row.record_id.trim_start_matches("0x")).unwrap_or_default().as_slice()).unwrap_or([0u8; 32]),
                ).await.ok().flatten(),
            };
            let amount = n("amount").unwrap_or(0).max(0);
            if s("purpose").as_deref() == Some("rearm") {
                if let Some(ref_id) = s("ref_id") {
                    let paid = sqlx::query(
                        "UPDATE survival_rearms SET status = 'paid', tx_hash = $3 WHERE wallet_address = $1 AND ref = $2 AND status <> 'paid'",
                    )
                    .bind(&row.wallet).bind(&ref_id).bind(&tx).execute(db).await
                    .map(|r| r.rows_affected() == 1).unwrap_or(false);
                    if paid {
                        crate::handlers::ledger::insert_ledger_entry(
                            db, &row.wallet, "survival_rearm", rust_decimal::Decimal::from(amount), tx.as_deref(), None,
                            crate::services::chain_id::ChainId::Celo,
                        ).await;
                    }
                }
            }
            if let Some(h) = tx.as_deref() {
                let _ = sqlx::query(
                    "INSERT INTO player_payments (ref, wallet, purpose, tx_hash, sent_by, amount_wei)
                     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
                )
                .bind(&row.record_id).bind(&row.wallet).bind(s("purpose").unwrap_or_default()).bind(h)
                .bind(sent_by.unwrap_or("relay"))
                .bind(rust_decimal::Decimal::from(amount) * rust_decimal::Decimal::from(1_000_000_000_000_000_000u64))
                .execute(db).await;
            }
        }
        SignedKind::RewardMain | SignedKind::RewardEndless => {
            // The settle functions see the ref used on-chain and credit the ledger once.
            let amount = n("amount").unwrap_or(0).max(0) as u64;
            let wallet = row.wallet.as_str();
            match s("source").as_deref() {
                Some("first_clear") => {
                    let level = n("level").unwrap_or(0) as i32;
                    crate::handlers::battles::settle_first_clear_bounty(db, chain, wallet, level, amount, tx).await;
                }
                Some("op_play") => {
                    if let Some(bid) = s("battle_id").and_then(|b| Uuid::parse_str(&b).ok()) {
                        let level = n("level").unwrap_or(0) as i32;
                        crate::handlers::battles::settle_op_play_bounty(db, chain, bid, wallet, level, amount, tx).await;
                    }
                }
                Some("rank_up") => {
                    if let Some(rank) = s("rank") {
                        crate::handlers::battles::settle_rank_up_reward(db, chain, wallet, &rank, amount, tx).await;
                    }
                }
                Some("endless") => {
                    if let (Some(sid), Ok(addr)) = (s("session_id").and_then(|b| Uuid::parse_str(&b).ok()), wallet.parse::<Address>()) {
                        let wave = n("wave").unwrap_or(0) as i32;
                        crate::handlers::endless::settle_endless_reward(db, chain, wallet, sid, wave, addr, amount, tx).await;
                    }
                }
                Some("duel_win") => {
                    // One chunk of a duel winner's payout: ledger it, and note the tx on the duel.
                    crate::handlers::ledger::insert_ledger_entry(
                        db, wallet, "duel_payout", rust_decimal::Decimal::from(amount), tx.as_deref(), None,
                        crate::services::chain_id::ChainId::Celo,
                    ).await;
                    if let (Some(did), Some(h)) = (s("duel_id").and_then(|b| Uuid::parse_str(&b).ok()), tx.as_deref()) {
                        let _ = sqlx::query("UPDATE duels SET payout_tx = $1 WHERE id = $2 AND payout_tx IS NULL")
                            .bind(h).bind(did).execute(db).await;
                    }
                }
                Some("season") => {
                    // A prize chunk landed; the settle marks the prize paid once every chunk has.
                    if let Some(sid) = s("season_id").and_then(|b| Uuid::parse_str(&b).ok()) {
                        let total = n("total").unwrap_or(0).max(0) as u64;
                        crate::handlers::seasons::settle_season_payout(db, chain, sid, wallet, total, tx).await;
                        crate::handlers::seasons::mark_season_paid_if_done(db, sid).await;
                    }
                }
                Some("referral_campaign") => {
                    if let Some(cid) = s("campaign_id").and_then(|b| Uuid::parse_str(&b).ok()) {
                        let total = n("total").unwrap_or(0).max(0) as u64;
                        crate::handlers::campaigns::settle_referral_campaign_payout(db, chain, cid, wallet, total, tx).await;
                        crate::handlers::campaigns::mark_campaign_paid_if_done(db, cid).await;
                    }
                }
                other => tracing::warn!("outbox: reward {} landed with unknown source {:?}", row.id, other),
            }
        }
    }
}

/// One worker pass: settle every record past its grace period. Returns (looked, moved).
pub async fn sweep(db: &sqlx::PgPool, chain: &ChainWriter) -> (usize, usize) {
    let rows: Vec<Row> = sqlx::query_as::<_, Row>(&format!(
        "SELECT {} FROM onchain_outbox
         WHERE (status IN ('issued','player_sent') AND relay_after < now())
            OR (status = 'relaying' AND sent_at < now() - interval '5 minutes')
         ORDER BY created_at ASC LIMIT 25",
        ROW_COLS
    ))
    .fetch_all(db).await.unwrap_or_default();
    let looked = rows.len();
    let mut moved = 0;
    for row in rows {
        if matches!(settle(db, chain, row, false).await, "landed" | "relayed") { moved += 1; }
    }
    (looked, moved)
}

/// End-to-end against a local Celo fork whose contracts were upgraded as the Safe
/// (see the PR notes). Skipped unless OUTBOX_E2E=1 with TEST_DATABASE_URL and the
/// ChainWriter env (CELO_RPC_URL, BACKEND_PRIVATE_KEY, contract addresses) set.
#[cfg(test)]
mod e2e {
    use super::*;
    use ethers::middleware::SignerMiddleware;
    use ethers::providers::{Http, Middleware, Provider};
    use ethers::signers::{LocalWallet, Signer};
    use ethers::types::TransactionRequest;

    /// A throwaway test wallet, derived (not stored) so no key sits in the repo.
    fn player_wallet() -> LocalWallet {
        LocalWallet::from_bytes(&ethers::utils::keccak256("valor-outbox-e2e-player")).unwrap().with_chain_id(42220u64)
    }

    async fn status(db: &sqlx::PgPool, kind: &str, id: [u8; 32]) -> (String, Option<String>, Option<String>) {
        sqlx::query_as("SELECT status, sent_by, tx_hash FROM onchain_outbox WHERE kind = $1 AND record_id = $2")
            .bind(kind).bind(hex32(id)).fetch_one(db).await.unwrap()
    }

    #[tokio::test]
    #[allow(non_snake_case)]
    async fn player_sends_battle_and_relay_falls_back_on_reward() {
        if std::env::var("OUTBOX_E2E").ok().as_deref() != Some("1") { return; }
        let db = sqlx::PgPool::connect(&std::env::var("TEST_DATABASE_URL").unwrap()).await.unwrap();
        let chain = ChainWriter::from_env().expect("chain env");
        assert!(chain.refresh_signed_records_live().await, "signed records should be live on the upgraded fork");
        // A clean slate: earlier runs' leftovers would otherwise be swept here too.
        sqlx::query("UPDATE onchain_outbox SET status = 'failed' WHERE status IN ('issued','player_sent','relaying')")
            .execute(&db).await.unwrap();
        let wallet = player_wallet();
        let addr: Address = wallet.address();
        let player_str = format!("{:?}", addr);
        let PLAYER: &str = player_str.as_str();
        sqlx::query("INSERT INTO players (wallet_address, character_name, play_style) VALUES ($1, 'E2E', 'Fighter') ON CONFLICT DO NOTHING")
            .bind(PLAYER).execute(&db).await.unwrap();

        // 1. A battle record the PLAYER's wallet sends.
        let bid = Uuid::new_v4();
        sqlx::query("INSERT INTO battles (id, challenger_wallet, opponent_wallet, winner_wallet, is_bot) VALUES ($1, $2, 'bot', $2, true)")
            .bind(bid).bind(PLAYER).execute(&db).await.unwrap();
        let tx = chain.sign_battle(crate::handlers::battles::uuid_to_bytes32(bid), addr, Address::zero(), 10, 0, true);
        assert!(issue(&db, &tx, PLAYER, json!({"battle_id": bid.to_string()})).await);
        assert!(issue(&db, &tx, PLAYER, json!({"battle_id": bid.to_string()})).await); // re-issue: no duplicate
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM onchain_outbox WHERE record_id = $1")
            .bind(hex32(tx.id)).fetch_one(&db).await.unwrap();
        assert_eq!(n, 1);
        let pending = pending_for(&db, PLAYER).await;
        let item = pending.iter().find(|i| i["kind"] == "battle").expect("battle pending");
        let out_id = Uuid::parse_str(item["id"].as_str().unwrap()).unwrap();

        let provider = Provider::<Http>::try_from(std::env::var("CELO_RPC_URL").unwrap()).unwrap();
        let player_client = SignerMiddleware::new(provider, wallet);
        let req = TransactionRequest::new()
            .to(Address::from_str(item["to"].as_str().unwrap()).unwrap())
            .data(Bytes::from_str(item["data"].as_str().unwrap()).unwrap());
        let receipt = player_client.send_transaction(req, None).await.unwrap().await.unwrap().unwrap();
        assert_eq!(receipt.from, addr, "the player is the transaction sender");
        let hash = format!("{:?}", receipt.transaction_hash);
        assert!(mark_player_sent(&db, out_id, PLAYER, &hash).await);
        assert_eq!(settle_id(&db, &chain, out_id, false).await, "landed");
        let (st, by, h) = status(&db, "battle", tx.id).await;
        assert_eq!((st.as_str(), by.as_deref(), h.as_deref()), ("landed", Some("player"), Some(hash.as_str())));
        let rec: i64 = sqlx::query_scalar("SELECT count(*) FROM battle_chain_records WHERE battle_id = $1 AND tx_hash = $2")
            .bind(bid).bind(&hash).fetch_one(&db).await.unwrap();
        assert_eq!(rec, 1, "battle tx row written once it landed");

        // 2. A reward the player NEVER sends: the relay sends it after the grace period,
        //    and the bounty row + ledger are credited exactly once.
        let level = 1_000 + (rand_level() % 1_000_000) as i32; // unique per run, so reruns never collide
        sqlx::query("INSERT INTO first_clear_bounties (wallet_address, level, amount, status) VALUES ($1, $2, 10, 'pending') ON CONFLICT DO NOTHING")
            .bind(PLAYER).bind(level).execute(&db).await.unwrap();
        let reference = ethers::utils::keccak256(format!("first_clear:{}:{}", PLAYER, level).as_bytes());
        let rtx = chain.sign_reward(false, addr, 10, reference).unwrap();
        assert!(issue(&db, &rtx, PLAYER, json!({"source": "first_clear", "level": level, "amount": 10})).await);
        assert!(is_open(&db, SignedKind::RewardMain, reference).await);
        let before = chain.g_balance(addr).await.unwrap();

        let (looked, _) = sweep(&db, &chain).await;
        assert_eq!(looked, 0, "nothing is relayed inside the grace period");
        sqlx::query("UPDATE onchain_outbox SET relay_after = now() - interval '1 second' WHERE record_id = $1")
            .bind(hex32(reference)).execute(&db).await.unwrap();
        let (looked, moved) = sweep(&db, &chain).await;
        assert_eq!((looked, moved), (1, 1));
        let (st, by, h) = status(&db, "reward_main", reference).await;
        assert_eq!((st.as_str(), by.as_deref()), ("relayed", Some("relay")));
        let after = chain.g_balance(addr).await.unwrap();
        assert_eq!(after - before, ethers::types::U256::from(10u64) * ethers::types::U256::exp10(18));
        let (bstatus, btx): (String, Option<String>) = sqlx::query_as(
            "SELECT status, tx_hash FROM first_clear_bounties WHERE wallet_address = $1 AND level = $2")
            .bind(PLAYER).bind(level).fetch_one(&db).await.unwrap();
        assert_eq!(bstatus, "paid");
        assert_eq!(btx, h, "the bounty row records the real payout tx");
        assert!(!is_open(&db, SignedKind::RewardMain, reference).await);
        assert_eq!(sweep(&db, &chain).await.0, 0, "nothing left to do");
        // A second landing check is a no-op (no double credit).
        assert_eq!(settle_id(&db, &chain, sqlx::query_scalar("SELECT id FROM onchain_outbox WHERE record_id = $1")
            .bind(hex32(reference)).fetch_one(&db).await.unwrap(), false).await, "final");
    }

    /// A 15,000 G$ season prize goes out as two signed claims with a day's grace.
    /// The winner sends one; the relay sends the other once its grace ends; the prize
    /// is credited exactly once, when the last chunk lands. Then the gas refund.
    #[tokio::test]
    #[allow(non_snake_case)]
    async fn prize_claims_and_gas_refund() {
        if std::env::var("OUTBOX_E2E").ok().as_deref() != Some("1") { return; }
        let db = sqlx::PgPool::connect(&std::env::var("TEST_DATABASE_URL").unwrap()).await.unwrap();
        let chain = ChainWriter::from_env().expect("chain env");
        assert!(chain.refresh_signed_records_live().await);
        sqlx::query("UPDATE onchain_outbox SET status = 'failed' WHERE status IN ('issued','player_sent','relaying')")
            .execute(&db).await.unwrap();
        let wallet = player_wallet();
        let addr = wallet.address();
        let player_str = format!("{:?}", addr);
        let PLAYER: &str = player_str.as_str();
        sqlx::query("INSERT INTO players (wallet_address, character_name, play_style) VALUES ($1, 'E2E', 'Fighter') ON CONFLICT DO NOTHING")
            .bind(PLAYER).execute(&db).await.unwrap();
        let season: Uuid = sqlx::query_scalar("INSERT INTO seasons (name, starts_at, seed) VALUES ('E2E', now() - interval '2 days', 1) RETURNING id")
            .fetch_one(&db).await.unwrap();
        sqlx::query("INSERT INTO season_payouts (season_id, wallet_address, rank, waves, amount_g) VALUES ($1, $2, 1, 10, 15000)")
            .bind(season).bind(PLAYER).execute(&db).await.unwrap();
        let before = chain.g_balance(addr).await.unwrap();

        // The payout run: two claims issued, nothing paid yet, nothing relayed early.
        assert!(!crate::handlers::seasons::settle_season_payout(&db, &chain, season, PLAYER, 15000, None).await);
        assert!(!crate::handlers::seasons::settle_season_payout(&db, &chain, season, PLAYER, 15000, None).await, "a re-run issues nothing new");
        let items: Vec<(Uuid, String, String, bool)> = sqlx::query_as(
            "SELECT id, to_addr, data, relay_after > now() + interval '23 hours' FROM onchain_outbox
             WHERE meta->>'season_id' = $1 ORDER BY (meta->>'chunk')::int")
            .bind(season.to_string()).fetch_all(&db).await.unwrap();
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|i| i.3), "prize claims wait a day before the relay sends them");
        assert_eq!(sweep(&db, &chain).await.0, 0);

        // The winner claims chunk 0 from their own wallet.
        let provider = Provider::<Http>::try_from(std::env::var("CELO_RPC_URL").unwrap()).unwrap();
        let client = SignerMiddleware::new(provider, wallet);
        let req = TransactionRequest::new().to(Address::from_str(&items[0].1).unwrap()).data(Bytes::from_str(&items[0].2).unwrap());
        let rc = client.send_transaction(req, None).await.unwrap().await.unwrap().unwrap();
        let h0 = format!("{:?}", rc.transaction_hash);
        assert!(mark_player_sent(&db, items[0].0, PLAYER, &h0).await);
        assert_eq!(settle_id(&db, &chain, items[0].0, false).await, "landed");
        assert_eq!(settle_id(&db, &chain, items[0].0, false).await, "final");
        let st: String = sqlx::query_scalar("SELECT status FROM season_payouts WHERE season_id = $1").bind(season).fetch_one(&db).await.unwrap();
        assert_ne!(st, "paid", "not paid while a chunk is still waiting");

        // Chunk 1's grace ends; the relay sends it and the prize is paid, once.
        sqlx::query("UPDATE onchain_outbox SET relay_after = now() - interval '1 second' WHERE id = $1").bind(items[1].0).execute(&db).await.unwrap();
        assert_eq!(sweep(&db, &chain).await, (1, 1));
        let (st, tx): (String, Option<String>) = sqlx::query_as("SELECT status, tx_hash FROM season_payouts WHERE season_id = $1")
            .bind(season).fetch_one(&db).await.unwrap();
        assert_eq!(st, "paid");
        assert!(tx.is_some());
        let ledger: i64 = sqlx::query_scalar("SELECT count(*) FROM g_ledger WHERE wallet_address = $1 AND category = 'season_reward' AND amount = 15000 AND tx_hash = $2")
            .bind(PLAYER).bind(&tx).fetch_one(&db).await.unwrap();
        assert_eq!(ledger, 1, "credited exactly once");
        let paid_status: String = sqlx::query_scalar("SELECT payout_status FROM seasons WHERE id = $1").bind(season).fetch_one(&db).await.unwrap();
        assert_eq!(paid_status, "paid");
        assert_eq!(chain.g_balance(addr).await.unwrap() - before, ethers::types::U256::from(15000u64) * ethers::types::U256::exp10(18));
        assert!(crate::handlers::seasons::settle_season_payout(&db, &chain, season, PLAYER, 15000, None).await, "re-run after paid is a no-op success");

        // Gas: the player's own claim was counted; refund once it passes the minimum.
        let spent: rust_decimal::Decimal = sqlx::query_scalar("SELECT play_spent_wei FROM gas_topups WHERE wallet_address = $1")
            .bind(PLAYER).fetch_one(&db).await.unwrap();
        assert!(spent > rust_decimal::Decimal::ZERO, "player-paid gas is recorded");
        sqlx::query("UPDATE gas_topups SET play_spent_wei = play_spent_wei + 60000000000000000 WHERE wallet_address = $1")
            .bind(PLAYER).execute(&db).await.unwrap();
        let celo_before = chain.celo_balance(addr).await.unwrap();
        assert!(refund_gas(&db, &chain).await >= 1);
        let celo_after = chain.celo_balance(addr).await.unwrap();
        assert!(celo_after > celo_before, "refund sent");
        let owed: rust_decimal::Decimal = sqlx::query_scalar(
            "SELECT play_spent_wei - play_total_wei - play_refunded_wei FROM gas_topups WHERE wallet_address = $1")
            .bind(PLAYER).fetch_one(&db).await.unwrap();
        assert_eq!(owed, rust_decimal::Decimal::ZERO, "nothing left owed");
        assert_eq!(refund_gas(&db, &chain).await, 0, "no second refund");
    }

    fn rand_level() -> u32 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().subsec_nanos()
    }
}
