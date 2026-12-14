//! Supplies: armor plates and grenades, bought one at a time and brought into fights.
//!
//! `inventory` is own-it-or-don't; supplies are COUNTS that go down as they're
//! used, so they live in `player_supplies`. Each one is paid in G$ with one signed
//! EIP-2612 permit: the relay moves player → reward pool (the same path a debt
//! settlement takes), then the pack is credited. The game reports each bought
//! plate fitted / grenade thrown through `use`; free pickups from enemies never
//! touch this.
//!
//!   GET  /players/{wallet}/supplies        → counts + the packs on sale
//!   POST /players/{wallet}/supplies/buy    → permit for a pack's exact price
//!   POST /players/{wallet}/supplies/use    → one bought plate/grenade was used

use actix_web::{web, HttpRequest, HttpResponse};
use ethers::types::{Address, U256};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::json;

use crate::utils::normalize_wallet;
use crate::AppState;

/// A pack on sale. Prices are whole G$ and server-authoritative: the client's
/// signed amount must equal this exactly.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pack {
    pub id: &'static str,
    pub name: &'static str,
    pub plates: i32,
    pub grenades: i32,
    pub price_g: u64,
}

/// One of each, priced per unit: a tap buys exactly one. Plates are something
/// you use most matches, so they're priced to buy two or three at a time, not
/// to stockpile; grenades are the cheaper extra. Enemies still drop the
/// occasional free one (rarely, see FpsSim).
pub const PACKS: [Pack; 2] = [
    Pack { id: "plate",   name: "Armor Plate",  plates: 1, grenades: 0, price_g: 50 },
    Pack { id: "grenade", name: "Frag Grenade", plates: 0, grenades: 1, price_g: 20 },
];

/// Most of either a player can hold in stock. Supplies are for the next few
/// fights, not a hoard: a fight carries at most 3 of each, so 10 is a few
/// matches' worth. The buy handler refuses a purchase past this.
pub const MAX_STOCK: i32 = 10;

pub fn pack(id: &str) -> Option<Pack> {
    PACKS.iter().copied().find(|p| p.id == id)
}

fn price_wei(p: &Pack) -> U256 {
    U256::from(p.price_g) * U256::exp10(18)
}

async fn counts(db: &sqlx::PgPool, wallet: &str) -> (i32, i32) {
    sqlx::query_as::<_, (i32, i32)>("SELECT plates, grenades FROM player_supplies WHERE wallet_address = $1")
        .bind(wallet)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .unwrap_or((0, 0))
}

fn packs_json() -> serde_json::Value {
    json!(PACKS.iter().map(|p| json!({
        "id": p.id, "name": p.name, "plates": p.plates, "grenades": p.grenades, "price_g": p.price_g,
    })).collect::<Vec<_>>())
}

pub async fn get_supplies(state: web::Data<AppState>, path: web::Path<String>) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    let (plates, grenades) = counts(&state.db, &wallet).await;
    HttpResponse::Ok().json(json!({ "plates": plates, "grenades": grenades, "packs": packs_json(), "max_stock": MAX_STOCK }))
}

#[derive(Deserialize)]
pub struct BuyRequest {
    pub pack: String,
    /// The permit's value, in G$ wei — must equal the pack's price exactly.
    pub amount_wei: String,
    pub deadline: u64,
    pub v: u8,
    pub r: String,
    pub s: String,
    /// Player payments (services/payments.rs): the client's key, and the hash if the
    /// player's own wallet already sent it.
    #[serde(default)]
    pub pay_key: Option<String>,
    #[serde(default)]
    pub tx_hash: Option<String>,
}

pub async fn buy_pack(
    state: web::Data<AppState>,
    path: web::Path<String>,
    body: web::Json<BuyRequest>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    let from: Address = match wallet.parse() {
        Ok(a) => a,
        Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"})),
    };
    let Some(p) = pack(&body.pack) else {
        return HttpResponse::BadRequest().json(json!({"error": "Unknown pack"}));
    };

    // Must be a registered player (the tables reference players).
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM players WHERE wallet_address = $1)")
        .bind(&wallet).fetch_one(&state.db).await.unwrap_or(false);
    if !exists {
        return HttpResponse::NotFound().json(json!({"error": "Player not found"}));
    }

    // Don't take money for supplies we'd then refuse to store. Only check the
    // resource this pack actually grants — a player already at cap on plates
    // (e.g. grandfathered from before MAX_STOCK dropped) must still be able to
    // buy grenades.
    let (have_plates, have_grenades) = counts(&state.db, &wallet).await;
    if (p.plates > 0 && have_plates + p.plates > MAX_STOCK) || (p.grenades > 0 && have_grenades + p.grenades > MAX_STOCK) {
        return HttpResponse::Conflict().json(json!({"error": format!("You can hold at most {} of each", MAX_STOCK)}));
    }

    let need = price_wei(&p);
    match U256::from_dec_str(&body.amount_wei) {
        Ok(signed) if signed == need => {}
        Ok(_) => return HttpResponse::BadRequest().json(json!({"error": "Signed amount must equal the pack price"})),
        Err(_) => return HttpResponse::BadRequest().json(json!({"error": "Invalid amount"})),
    }

    let chain = match state.chain.as_ref() {
        Some(c) => c,
        None => return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"})),
    };
    let pool = match chain.reward_pool_address() {
        Some(a) => a,
        None => return HttpResponse::ServiceUnavailable().json(json!({"error": "Reward pool not configured"})),
    };
    // Under player payments the player's own wallet pays (services/payments.rs);
    // the relay is only a fallback inside `take`, so this check doesn't apply there
    // (matches duels.rs / debts.rs, which skip it the same way).
    if !chain.payments_live() && !chain.relay_can_pay().await {
        return HttpResponse::ServiceUnavailable().json(json!({
            "error": "Valor can't process purchases right now, our relay is out of gas. You have not been charged.",
            "code": crate::services::chain::RELAY_OUT_OF_GAS,
        }));
    }

    // Move the G$ (player → reward pool). With player payments live, the player's
    // own wallet pays through the pool (services/payments.rs, one-time ref, relay
    // fallback with the same permit); before that, the relay's transferFrom with
    // the permit. Either way the permit / ref makes it single-use.
    let paid = if chain.payments_live() {
        let key = body.pay_key.clone().filter(|k| crate::services::payments::valid_key(k))
            .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        let signed = crate::services::payments::Permit { value: need, deadline: body.deadline, v: body.v, r: &body.r, s: &body.s };
        crate::services::payments::take(
            &state.db, chain, "supplies", &wallet, &key, pool, need, Address::zero(), U256::zero(),
            body.tx_hash.as_deref(), &signed,
        ).await
    } else {
        chain.transfer_g_for(from, pool, need, body.deadline, body.v, &body.r, &body.s).await.map(|h| format!("{:?}", h))
    };
    let hash = match paid {
        Ok(h) => h,
        Err(e) => {
            tracing::warn!("supply purchase payment failed for {} {}: {}", wallet, p.id, e);
            let msg = if e.contains("permit") { "Signature expired or invalid — try again".to_string() } else { e };
            return HttpResponse::BadRequest().json(json!({"error": msg}));
        }
    };

    // Paid — credit the pack. Logged loudly if it fails, since the G$ has moved.
    let credited = sqlx::query_as::<_, (i32, i32)>(
        "INSERT INTO player_supplies (wallet_address, plates, grenades)
         VALUES ($1, $2, $3)
         ON CONFLICT (wallet_address) DO UPDATE
           SET plates = LEAST(player_supplies.plates + EXCLUDED.plates, $4),
               grenades = LEAST(player_supplies.grenades + EXCLUDED.grenades, $4),
               updated_at = now()
         RETURNING plates, grenades",
    )
    .bind(&wallet).bind(p.plates).bind(p.grenades).bind(MAX_STOCK)
    .fetch_one(&state.db)
    .await;
    let (plates, grenades) = match credited {
        Ok(c) => c,
        Err(e) => {
            tracing::error!("supply purchase PAID but not credited: {} {} tx={} — {}", wallet, p.id, hash, e);
            return HttpResponse::InternalServerError().json(json!({"error": "Paid, but crediting failed; contact support", "tx_hash": hash}));
        }
    };
    // The UPSERT clamps to MAX_STOCK, so a concurrent purchase (or a stale read in
    // the pre-check above) can land here short of what was paid for. Payment
    // already moved, so this can't be refused after the fact; log it the same way
    // a failed credit is, so it gets the same manual follow-up.
    let expected_plates = have_plates.min(MAX_STOCK) + p.plates;
    let expected_grenades = have_grenades.min(MAX_STOCK) + p.grenades;
    if plates < expected_plates || grenades < expected_grenades {
        tracing::error!(
            "supply purchase PAID but capped below expected: {} {} tx={} got=({},{}) expected=({},{})",
            wallet, p.id, hash, plates, grenades, expected_plates, expected_grenades
        );
    }
    let amount = Decimal::from(p.price_g);
    let _ = sqlx::query(
        "INSERT INTO supply_purchases (wallet_address, pack, plates, grenades, amount_g, tx_hash)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(&wallet).bind(p.id).bind(p.plates).bind(p.grenades).bind(amount).bind(&hash)
    .execute(&state.db).await;
    crate::handlers::ledger::insert_ledger_entry(
        &state.db, &wallet, "supply_purchase", amount, Some(&hash), None,
        crate::services::chain_id::ChainId::Celo,
    ).await;

    tracing::info!("supplies: {} bought {} for {} G$ tx={}", wallet, p.id, p.price_g, hash);
    HttpResponse::Ok().json(json!({ "ok": true, "tx_hash": hash, "plates": plates, "grenades": grenades }))
}

#[derive(Deserialize)]
pub struct UseRequest {
    /// "plate" or "grenade".
    pub kind: String,
}

pub async fn use_supply(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
    body: web::Json<UseRequest>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let col = match body.kind.as_str() {
        "plate" => "plates",
        "grenade" => "grenades",
        _ => return HttpResponse::BadRequest().json(json!({"error": "Unknown supply"})),
    };
    // Never below zero: a stray duplicate report just does nothing.
    let sql = format!(
        "UPDATE player_supplies SET {col} = GREATEST({col} - 1, 0), updated_at = now()
         WHERE wallet_address = $1 RETURNING plates, grenades"
    );
    let row = sqlx::query_as::<_, (i32, i32)>(&sql).bind(&wallet).fetch_optional(&state.db).await;
    match row {
        Ok(Some((plates, grenades))) => HttpResponse::Ok().json(json!({ "plates": plates, "grenades": grenades })),
        Ok(None) => HttpResponse::Ok().json(json!({ "plates": 0, "grenades": 0 })),
        Err(e) => {
            tracing::error!("supply use failed for {}: {}", wallet, e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_pack_is_findable_priced_and_gives_something() {
        for p in PACKS {
            assert_eq!(pack(p.id), Some(p));
            assert!(p.price_g > 0);
            assert!(p.plates > 0 || p.grenades > 0);
            assert!(p.plates <= MAX_STOCK && p.grenades <= MAX_STOCK);
        }
        assert_eq!(pack("free_stuff"), None);
    }

    #[test]
    fn each_buy_is_exactly_one_at_its_unit_price() {
        let plate = pack("plate").unwrap();
        assert_eq!((plate.plates, plate.grenades, plate.price_g), (1, 0, 50));
        let nade = pack("grenade").unwrap();
        assert_eq!((nade.plates, nade.grenades, nade.price_g), (0, 1, 20));
        // The old bulk packs are gone: a stale client can't buy at the old rates.
        assert_eq!(pack("plates_10"), None);
    }

    #[test]
    fn price_is_whole_g_in_wei() {
        assert_eq!(price_wei(&pack("plate").unwrap()), U256::from(50u64) * U256::exp10(18));
    }
}
