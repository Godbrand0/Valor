use actix_web::{web, HttpResponse};
use ethers::types::{Address, U256};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::AppState;
use crate::models::item::Item;
use crate::utils::normalize_wallet;

/// Every item, each tagged with `drop_state` ("live" | "upcoming" | "vaulted",
/// null for ordinary items) and `drop_edition`. Nothing is filtered out: owners'
/// inventories resolve their items from this list, vaulted drops included. The
/// shop hides upcoming/vaulted exclusives itself; purchases are gated server-side.
pub async fn list_items(state: web::Data<AppState>) -> HttpResponse {
    let result = sqlx::query_as::<_, Item>(
        "SELECT * FROM items ORDER BY price_g ASC",
    )
    .fetch_all(&state.db)
    .await;

    let items = match result {
        Ok(i) => i,
        Err(e) => {
            tracing::error!("Failed to fetch items: {}", e);
            return HttpResponse::InternalServerError().json(json!({"error": "Failed to fetch items"}));
        }
    };

    let drops = crate::handlers::weapon_drops::item_drop_states(&state.db).await;
    let tagged: Vec<serde_json::Value> = items
        .iter()
        .map(|i| {
            let mut v = serde_json::to_value(i).unwrap_or(serde_json::Value::Null);
            if let Some(o) = v.as_object_mut() {
                let (st, ed) = drops.get(&i.id).map_or((None, None), |(s, e)| (Some(*s), *e));
                o.insert("drop_state".into(), json!(st));
                o.insert("drop_edition".into(), json!(ed));
            }
            v
        })
        .collect();
    HttpResponse::Ok().json(tagged)
}

// ── POST /items/:id/purchase ──────────────────────────────────────────────────
// Internal/admin endpoint — records inventory without a G$ check.
// The relay endpoint below is the user-facing purchase path.
#[derive(Deserialize)]
pub struct PurchaseRequest {
    pub wallet_address: String,
}

pub async fn purchase_item(
    state: web::Data<AppState>,
    path: web::Path<Uuid>,
    body: web::Json<PurchaseRequest>,
) -> HttpResponse {
    let item_id = path.into_inner();
    let wallet  = normalize_wallet(&body.wallet_address);

    let item = sqlx::query_as::<_, Item>("SELECT * FROM items WHERE id = $1")
        .bind(item_id)
        .fetch_optional(&state.db)
        .await;

    let item = match item {
        Ok(Some(i)) => i,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "Item not found"})),
        Err(_) => return HttpResponse::InternalServerError().json(json!({"error": "Database error"})),
    };

    if let Some(remaining) = item.remaining_supply {
        if remaining <= 0 {
            return HttpResponse::Conflict().json(json!({"error": "Item sold out"}));
        }
    }

    let inv_result = sqlx::query(
        "INSERT INTO inventory (wallet_address, item_id, equipped, acquired_at)
         VALUES ($1, $2, false, now())
         ON CONFLICT (wallet_address, item_id) DO NOTHING",
    )
    .bind(&wallet)
    .bind(item_id)
    .execute(&state.db)
    .await;

    if inv_result.is_err() {
        return HttpResponse::InternalServerError().json(json!({"error": "Failed to record purchase"}));
    }

    let _ = sqlx::query(
        "UPDATE items SET remaining_supply = GREATEST(0, remaining_supply - 1) WHERE id = $1 AND remaining_supply IS NOT NULL",
    )
    .bind(item_id)
    .execute(&state.db)
    .await;

    HttpResponse::Ok().json(json!({ "success": true, "item_id": item_id }))
}

// ── POST /items/:id/purchase-relay ────────────────────────────────────────────
// User-facing on-chain purchase via EIP-2612 permit relay.
// Frontend signs a permit (no CELO gas), backend submits purchaseWithPermit on-chain.
#[derive(Deserialize)]
pub struct RelayPurchaseRequest {
    pub wallet_address: String,
    pub deadline: u64,
    pub v: u8,
    pub r: String,
    pub s: String,
    /// Set when the player's own wallet already sent purchaseWithPermit (so the
    /// player, not the relay, is the transaction sender). Verified on-chain below.
    #[serde(default)]
    pub tx_hash: Option<String>,
    /// Charged off-chain weapons, with player payments live: the client's payment
    /// key (services/payments.rs).
    #[serde(default)]
    pub pay_key: Option<String>,
}

/// An off-chain item that is still CHARGED its price: weapons. (The older
/// off-chain items — ammo, attachments, field kit — are recorded without a
/// charge.) Registering a gun on-chain needs the Safe, so new guns are sold this
/// way instead: the player's permit pays the reward pool directly.
pub fn charges_offchain(item: &Item) -> bool {
    item.on_chain_id.is_none() && item.category == "weapon" && item.price_g > rust_decimal::Decimal::ZERO
}

/// A purchase or gift tx the player sent themselves: it must have succeeded and carry
/// the marketplace's own event for this buyer and item. Ok(None) means it is already
/// recorded: the on-chain event sync (services/event_listener.rs) got there first and
/// delivered + ledgered it, so the caller just reports success.
pub(crate) async fn verify_player_sent(
    state: &AppState,
    tx_hash: &str,
    buyer: Address,
    recipient: Option<Address>,
    on_chain_id: i16,
) -> Result<Option<String>, HttpResponse> {
    use std::str::FromStr;
    let hash = tx_hash.trim().to_lowercase();
    let Ok(h) = ethers::types::H256::from_str(&hash) else {
        return Err(HttpResponse::BadRequest().json(json!({"error": "Invalid transaction hash"})));
    };
    let Some(chain) = state.chain.as_ref() else {
        return Err(HttpResponse::ServiceUnavailable().json(json!({"error": "Chain not available"})));
    };
    match chain.verify_marketplace_tx(h, buyer, recipient, on_chain_id as u64).await {
        Ok(true) => {
            let recorded: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM g_ledger WHERE lower(tx_hash) = $1)")
                .bind(&hash).fetch_one(&state.db).await.unwrap_or(false);
            if !recorded {
                // The buyer paid this tx's gas themselves: count it toward their refund.
                let wallet = format!("{:?}", buyer);
                crate::services::outbox::note_player_gas(&state.db, chain, &wallet, &hash).await;
            }
            Ok(if recorded { None } else { Some(hash) })
        }
        Ok(false) => Err(HttpResponse::BadRequest().json(json!({"error": "That transaction is not this purchase"}))),
        Err(e) => Err(HttpResponse::BadRequest().json(json!({"error": e}))),
    }
}

pub async fn purchase_item_relay(
    state: web::Data<AppState>,
    path: web::Path<Uuid>,
    body: web::Json<RelayPurchaseRequest>,
) -> HttpResponse {
    let item_id = path.into_inner();
    let wallet  = normalize_wallet(&body.wallet_address);

    // Fetch item — need on_chain_id for the marketplace call
    let item = sqlx::query_as::<_, Item>("SELECT * FROM items WHERE id = $1")
        .bind(item_id)
        .fetch_optional(&state.db)
        .await;

    let item = match item {
        Ok(Some(i)) => i,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "Item not found"})),
        Err(_) => return HttpResponse::InternalServerError().json(json!({"error": "Database error"})),
    };

    if let Some(remaining) = item.remaining_supply {
        if remaining <= 0 {
            return HttpResponse::Conflict().json(json!({"error": "Item sold out"}));
        }
    }

    // An exclusive drop weapon is only on sale while its drop is live.
    if let Err(why) = crate::handlers::weapon_drops::exclusive_gate(&state.db, item_id).await {
        return HttpResponse::Conflict().json(json!({"error": why}));
    }

    // Guard against double-purchase
    let already_owned: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM inventory WHERE wallet_address = $1 AND item_id = $2)",
    )
    .bind(&wallet)
    .bind(item_id)
    .fetch_one(&state.db)
    .await
    .unwrap_or(false);

    if already_owned {
        return HttpResponse::Conflict().json(json!({"error": "Already owned"}));
    }

    let target = crate::services::chain_id::ChainId::Celo;

    // This is only used for the LEDGER — the contract charges from its own listing
    // — but the two must agree or reporting drifts away from what actually moved.
    let charged_price: rust_decimal::Decimal = item.price_g;

    let tx_hash: String;

    if let (Some(on_chain_id), Some(sent)) = (item.on_chain_id, body.tx_hash.as_deref()) {
        // The player's own wallet already bought it on-chain: verify, then deliver.
        let buyer: Address = match wallet.parse() {
            Ok(a) => a,
            Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"})),
        };
        tx_hash = match verify_player_sent(&state, sent, buyer, None, on_chain_id).await {
            Ok(Some(h)) => h,
            Ok(None) => return HttpResponse::Ok().json(json!({
                "success": true, "item_id": item_id, "wallet_address": wallet, "tx_hash": sent.trim().to_lowercase(),
            })),
            Err(resp) => return resp,
        };
    } else if let Some(on_chain_id) = item.on_chain_id {
        let buyer: Address = match wallet.parse() {
            Ok(a) => a,
            Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"})),
        };

        // Check the tank before spending the buyer's signature, so a relay with no
        // gas doesn't burn a permit nonce and send them round the "signature
        // invalid" loop.
        let relay_dry_error = || {
            HttpResponse::ServiceUnavailable().json(json!({
                "error": "Valor can't process purchases right now — our relay is out of gas. \
                          You have not been charged. This is on us, not your wallet.",
                "code": crate::services::chain::RELAY_OUT_OF_GAS,
            }))
        };

        let relay_result = {
            let chain = match state.chain.as_ref() {
                Some(c) => c,
                None => return HttpResponse::ServiceUnavailable()
                    .json(json!({"error": "Chain relay not available"})),
            };
            if !chain.relay_can_pay().await {
                tracing::error!("RELAY OUT OF GAS — refusing purchase for {} before taking the signature", wallet);
                return relay_dry_error();
            }
            chain
                .purchase_item_for(buyer, on_chain_id as u64, body.deadline, body.v, &body.r, &body.s)
                .await
        };

        tx_hash = match relay_result {
            Ok(hash) => format!("{:?}", hash),
            Err(e) => {
                tracing::warn!("purchase relay failed for {} on {:?}: {}", wallet, target, e);
                if crate::services::chain::is_out_of_gas(&e) {
                    return HttpResponse::ServiceUnavailable().json(json!({
                        "error": "Valor's relay ran out of gas mid-purchase. You have not been \
                                  charged — this is on us, not your wallet.",
                        "code": crate::services::chain::RELAY_OUT_OF_GAS,
                    }));
                }
                return HttpResponse::BadRequest().json(json!({"error": e}));
            }
        };
    } else if charges_offchain(&item) {
        // An off-chain WEAPON: charge its price player → reward pool, the same way
        // a supply pack is paid (player payments when live, else the relay's
        // transferFrom with this permit, whose spender is then the relay).
        let chain = match state.chain.as_ref() {
            Some(c) => c,
            None => return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"})),
        };
        let pool = match chain.reward_pool_address() {
            Some(p) => p,
            None => return HttpResponse::ServiceUnavailable().json(json!({"error": "Reward pool not configured"})),
        };
        let buyer: Address = match wallet.parse() {
            Ok(a) => a,
            Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"})),
        };
        let need = match U256::from_dec_str(&(item.price_g * rust_decimal::Decimal::from(1_000_000_000_000_000_000u64)).trunc().to_string()) {
            Ok(w) => w,
            Err(_) => return HttpResponse::InternalServerError().json(json!({"error": "Amount conversion failed"})),
        };
        let paid = if chain.payments_live() {
            let key = body.pay_key.clone().filter(|k| crate::services::payments::valid_key(k))
                .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
            let signed = crate::services::payments::Permit { value: need, deadline: body.deadline, v: body.v, r: &body.r, s: &body.s };
            crate::services::payments::take(
                &state.db, chain, "item", &wallet, &key, pool, need, Address::zero(), U256::zero(),
                body.tx_hash.as_deref(), &signed,
            ).await
        } else {
            if !chain.relay_can_pay().await {
                return HttpResponse::ServiceUnavailable().json(json!({
                    "error": "Valor can't process purchases right now — our relay is out of gas. You have not been charged.",
                    "code": crate::services::chain::RELAY_OUT_OF_GAS,
                }));
            }
            chain.transfer_g_for(buyer, pool, need, body.deadline, body.v, &body.r, &body.s).await.map(|h| format!("{:?}", h))
        };
        tx_hash = match paid {
            Ok(h) => h,
            Err(e) => {
                tracing::warn!("off-chain weapon payment failed for {} item {}: {}", wallet, item_id, e);
                let msg = if e.contains("permit") { "Signature expired or invalid — please try again".to_string() } else { e };
                return HttpResponse::BadRequest().json(json!({"error": msg}));
            }
        };
    } else {
        // Off-chain item (ammo, attachments, etc.) — the signed permit proves
        // intent; we record the purchase directly without a contract call.
        tx_hash = format!("offchain-{}", item_id);
    }

    // Record inventory + decrement supply. By this point an on-chain
    // purchase's G$ has already moved, so losing this race (astronomically
    // rare now that the earlier checks were only advisory) means the buyer
    // was charged for nothing — logged loudly since there's no way to
    // reverse that transfer from here.
    if let Err(resp) = deliver_item(&state.db, &wallet, item_id, item.remaining_supply.is_some()).await {
        tracing::error!("purchase delivery lost a race: {} item {} tx={} — needs a manual refund", wallet, item_id, tx_hash);
        return resp;
    }

    crate::handlers::ledger::insert_ledger_entry(
        &state.db, &wallet, "marketplace_purchase", charged_price, Some(&tx_hash), None,
        target,
    ).await;

    // Recirculate shop revenue: sweep what this purchase just added into the reward
    // pool (the prize pool that pays battles / rank-ups / bounties). On-chain items
    // only — off-chain items move no G$. Fire-and-forget so it never blocks or fails
    // the purchase response; the sweep is a no-op if nothing has accrued.
    if item.on_chain_id.is_some() {
        if let Some(chain) = state.chain.as_ref().cloned() {
            tokio::spawn(async move {
                if let Err(e) = chain.sweep_revenue_to_pool().await {
                    tracing::warn!("marketplace revenue sweep failed: {}", e);
                }
            });
        }
    }

    tracing::info!("Purchase confirmed: item={} buyer={} tx={}", item_id, wallet, tx_hash);

    HttpResponse::Ok().json(json!({
        "success": true,
        "item_id": item_id,
        "wallet_address": wallet,
        "tx_hash": tx_hash,
    }))
}

/// Grant `item_id` to `wallet` — and, if the item has limited supply,
/// decrement it — atomically and authoritatively, in one transaction. The
/// sold-out/already-owned checks callers run earlier are only a fast-path
/// rejection; this is what actually closes the race between two concurrent
/// deliveries of the item's last unit, or two concurrent grants of the same
/// item to the same wallet. Shared by every delivery path (purchase, gift)
/// so a future fix to this race only has to happen once.
pub async fn deliver_item(db: &sqlx::PgPool, wallet: &str, item_id: Uuid, limited_supply: bool) -> Result<(), HttpResponse> {
    let mut tx = match db.begin().await {
        Ok(t) => t,
        Err(_) => return Err(HttpResponse::InternalServerError().json(json!({"error": "Database error"}))),
    };

    if limited_supply {
        let decremented: Option<bool> = sqlx::query_scalar(
            "UPDATE items SET remaining_supply = remaining_supply - 1
             WHERE id = $1 AND remaining_supply > 0
             RETURNING true",
        )
        .bind(item_id).fetch_optional(&mut *tx).await.unwrap_or(None);
        if decremented != Some(true) {
            let _ = tx.rollback().await;
            return Err(HttpResponse::Conflict().json(json!({"error": "Item sold out"})));
        }
    }

    let delivered: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO inventory (wallet_address, item_id, equipped, acquired_at)
         VALUES ($1, $2, false, now()) ON CONFLICT (wallet_address, item_id) DO NOTHING
         RETURNING item_id",
    )
    .bind(wallet).bind(item_id).fetch_optional(&mut *tx).await.unwrap_or(None);
    if delivered.is_none() {
        let _ = tx.rollback().await;
        return Err(HttpResponse::Conflict().json(json!({"error": "Already owned"})));
    }

    tx.commit().await.map_err(|e| {
        tracing::error!("item delivery commit failed for {} item {}: {}", wallet, item_id, e);
        HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
    })
}

#[cfg(test)]
mod charge_tests {
    use super::*;
    use rust_decimal::Decimal;

    fn item(on_chain: Option<i16>, category: &str, price: i64) -> Item {
        serde_json::from_value(serde_json::json!({
            "id": Uuid::nil(), "on_chain_id": on_chain, "name": "x", "description": "", "rarity": "common",
            "category": category, "stat_boost": 0, "price_g": Decimal::from(price), "image_url": "",
            "layer_type": null, "layer_asset_url": null, "total_supply": null, "remaining_supply": null,
            "weapon_stats": null, "created_at": "2026-01-01T00:00:00Z"
        })).expect("item json")
    }

    #[test]
    fn off_chain_weapons_are_charged_and_nothing_else_changes() {
        assert!(charges_offchain(&item(None, "weapon", 300)));      // Breacher / Longhorn
        assert!(!charges_offchain(&item(Some(11), "weapon", 250))); // on-chain guns: the contract charges
        assert!(!charges_offchain(&item(None, "ammo", 40)));        // ammo behaves exactly as before
        assert!(!charges_offchain(&item(None, "weapon", 0)));       // a free weapon stays free
    }
}
