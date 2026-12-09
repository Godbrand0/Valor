use actix_web::{web, HttpRequest, HttpResponse};
use ethers::types::{Address, U256};
use serde::Deserialize;
use serde_json::json;

use crate::utils::normalize_wallet;
use crate::AppState;

// The GoodDollar claim needs ≥ 0.01 CELO on hand (mirrors MIN_CELO_FOR_CLAIM in the
// web app). We only ever drip when a wallet is under this.
const MIN_CELO_WEI: u128 = 10_000_000_000_000_000; // 0.01 CELO
// What we send when we do drip — a touch above the threshold so the claim clears and
// there's headroom for a few more days of claims before another top-up is needed.
const DRIP_WEI: u128 = 20_000_000_000_000_000; // 0.02 CELO

// ── POST /players/{wallet}/gas-topup ──────────────────────────────────────────
// Fallback gas faucet: if a real player's Magic wallet can't afford its UBI claim
// (GoodDollar's own faucet didn't come through), the relay drips a little CELO so
// they can pay their own gas. Guards against farming: the wallet must be a known
// player, must actually be under the claim threshold, and is rate-limited to one
// drip per 20h. The relay pays the (tiny) CELO.
#[derive(Deserialize)]
pub struct GasQuery {
    /// "play": gas for the player's own signed game records (services/outbox.rs).
    /// Absent: the original UBI-claim drip.
    pub purpose: Option<String>,
}

pub async fn gas_topup(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
    q: web::Query<GasQuery>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    match q.purpose.as_deref() {
        Some("play") => return play_topup(&state, &wallet, false).await,
        Some("purchase") => return play_topup(&state, &wallet, true).await,
        _ => {}
    }
    let addr: Address = match wallet.parse() {
        Ok(a) => a,
        Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"})),
    };

    // Anti-farm: only ever drip to a wallet that's an onboarded player.
    let is_player: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM players WHERE wallet_address = $1)",
    )
    .bind(&wallet)
    .fetch_one(&state.db)
    .await
    .unwrap_or(false);
    if !is_player {
        return HttpResponse::NotFound().json(json!({"error": "Unknown player"}));
    }

    let chain = match state.chain.as_ref() {
        Some(c) => c,
        None => return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"})),
    };

    // Only drip if the wallet is actually short on gas — a funded wallet needs nothing.
    let min_celo = U256::from(MIN_CELO_WEI);
    match chain.celo_balance(addr).await {
        Ok(bal) if bal >= min_celo => {
            return HttpResponse::Ok().json(json!({"funded": false, "reason": "wallet already has gas"}));
        }
        Ok(_) => {}
        Err(e) => {
            tracing::warn!("gas-topup: CELO balance read failed for {}: {}", wallet, e);
            return HttpResponse::ServiceUnavailable().json(json!({"error": "Could not read balance"}));
        }
    }

    // Claim the rate-limit slot atomically: a fresh row, or an existing one whose last
    // drip was > 20h ago, wins; a recent drip loses (returns no row) → rate-limited.
    let drip = rust_decimal::Decimal::from(DRIP_WEI);
    let claimed: Option<(i32,)> = sqlx::query_as(
        "INSERT INTO gas_topups (wallet_address, last_topup_at, total_wei, topup_count)
         VALUES ($1, now(), $2, 1)
         ON CONFLICT (wallet_address) DO UPDATE
           SET last_topup_at = now(),
               total_wei     = gas_topups.total_wei + $2,
               topup_count   = gas_topups.topup_count + 1
         WHERE gas_topups.last_topup_at < now() - interval '20 hours'
         RETURNING topup_count",
    )
    .bind(&wallet)
    .bind(drip)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    if claimed.is_none() {
        return HttpResponse::TooManyRequests()
            .json(json!({"funded": false, "reason": "already topped up recently"}));
    }

    // Send the drip. If it fails, release the slot so the player can retry immediately
    // rather than being locked out for 20h behind a failed send.
    match chain.send_celo(addr, U256::from(DRIP_WEI)).await {
        Ok(hash) => {
            let hash_str = format!("{:?}", hash);
            tracing::info!("gas-topup: dripped {} wei CELO to {} (tx {})", DRIP_WEI, wallet, hash_str);
            HttpResponse::Ok().json(json!({"funded": true, "tx_hash": hash_str}))
        }
        Err(e) => {
            let _ = sqlx::query(
                "UPDATE gas_topups
                    SET last_topup_at = now() - interval '20 hours',
                        total_wei   = GREATEST(0, gas_topups.total_wei - $2),
                        topup_count = GREATEST(0, gas_topups.topup_count - 1)
                  WHERE wallet_address = $1",
            )
            .bind(&wallet)
            .bind(drip)
            .execute(&state.db)
            .await;
            tracing::warn!("gas-topup: drip to {} failed: {}", wallet, e);
            HttpResponse::BadGateway().json(json!({"error": "Gas top-up failed, please try again"}))
        }
    }
}

// ── Play gas: CELO for the player's own signed game records ──────────────────
// Players send their own game records (battles, runs, rewards) so they are the
// transaction sender; the relay pays for it by keeping their wallet topped up.
// Only funded while the wallet actually has records waiting to send, only up to a
// small balance, and capped per day, so it can't be farmed for CELO.
// A record costs ~0.013 CELO at Celo's 200 gwei base fee, so 0.3 CELO is ~23 records
// and the day cap ~150: a long Endless session, not a farm.
// A wallet must hold gas LIMIT x MAX fee up front, about twice what a tx actually costs:
// a purchase (~308k gas) or reward claim (~357k) needs ~0.125-0.145 CELO on hand at
// Celo's 200 gwei base fee, even though it spends ~0.06-0.07. Below that the wallet
// refuses the send and the relay takes it. So refill well before that point.
const PLAY_MIN_WEI: u128 = 200_000_000_000_000_000;        // top up below 0.2 CELO
const PLAY_TARGET_WEI: u128 = 450_000_000_000_000_000;     // ...back up to 0.45 CELO
const PLAY_DAY_CAP_WEI: u128 = 2_000_000_000_000_000_000;  // at most 2 CELO per wallet per day

/// `for_purchase`: gas for a purchase or gift the player sends themselves. There are no
/// records waiting then, so the gate is holding G$ instead (a buyer needs G$ anyway).
async fn play_topup(state: &web::Data<AppState>, wallet: &str, for_purchase: bool) -> HttpResponse {
    let addr: Address = match wallet.parse() {
        Ok(a) => a,
        Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"})),
    };
    let is_player: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM players WHERE wallet_address = $1)")
        .bind(wallet).fetch_one(&state.db).await.unwrap_or(false);
    if !is_player {
        return HttpResponse::NotFound().json(json!({"error": "Unknown player"}));
    }
    let Some(chain) = state.chain.as_ref() else {
        return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"}));
    };
    let eligible = if for_purchase {
        chain.g_balance(addr).await.map(|b| b >= U256::exp10(18)).unwrap_or(false)
    } else {
        crate::services::outbox::has_open_for(&state.db, wallet).await
    };
    if !eligible {
        return HttpResponse::Ok().json(json!({"funded": false, "reason": "nothing to pay gas for"}));
    }
    let bal = match chain.celo_balance(addr).await {
        Ok(b) => b,
        Err(e) => {
            tracing::warn!("play gas: balance read failed for {}: {}", wallet, e);
            return HttpResponse::ServiceUnavailable().json(json!({"error": "Could not read balance"}));
        }
    };
    if bal >= U256::from(PLAY_MIN_WEI) {
        return HttpResponse::Ok().json(json!({"funded": false, "reason": "wallet already has gas"}));
    }
    let amount = U256::from(PLAY_TARGET_WEI) - bal;
    let amount_dec = rust_decimal::Decimal::from(amount.as_u128());
    let cap = rust_decimal::Decimal::from(PLAY_DAY_CAP_WEI);

    // Reserve today's budget atomically. A brand-new row gets an old last_topup_at so
    // it doesn't block the separate UBI-claim drip.
    let reserved: Option<(i32,)> = sqlx::query_as(
        "INSERT INTO gas_topups (wallet_address, last_topup_at, total_wei, topup_count, play_day, play_day_wei, play_total_wei)
         VALUES ($1, 'epoch', 0, 0, CURRENT_DATE, $2, $2)
         ON CONFLICT (wallet_address) DO UPDATE
           SET play_day       = CURRENT_DATE,
               play_day_wei   = CASE WHEN gas_topups.play_day = CURRENT_DATE THEN gas_topups.play_day_wei ELSE 0 END + $2,
               play_total_wei = gas_topups.play_total_wei + $2
         WHERE (CASE WHEN gas_topups.play_day = CURRENT_DATE THEN gas_topups.play_day_wei ELSE 0 END) + $2 <= $3
         RETURNING 1",
    )
    .bind(wallet).bind(amount_dec).bind(cap)
    .fetch_optional(&state.db).await.unwrap_or(None);
    if reserved.is_none() {
        return HttpResponse::TooManyRequests().json(json!({"funded": false, "reason": "daily gas budget used"}));
    }

    match chain.send_celo(addr, amount).await {
        Ok(hash) => {
            tracing::info!("play gas: topped {} up by {} wei CELO (tx {:?})", wallet, amount, hash);
            HttpResponse::Ok().json(json!({"funded": true, "tx_hash": format!("{:?}", hash)}))
        }
        Err(e) => {
            let _ = sqlx::query(
                "UPDATE gas_topups SET play_day_wei = GREATEST(0, play_day_wei - $2),
                                       play_total_wei = GREATEST(0, play_total_wei - $2)
                 WHERE wallet_address = $1",
            )
            .bind(wallet).bind(amount_dec).execute(&state.db).await;
            tracing::warn!("play gas: top-up to {} failed: {}", wallet, e);
            HttpResponse::BadGateway().json(json!({"error": "Gas top-up failed"}))
        }
    }
}
