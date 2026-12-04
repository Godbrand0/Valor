//! Player-sent signed records: the endpoints the web app uses to pick up records and
//! report what it did with them. See services/outbox.rs for the whole flow.

use actix_web::{web, HttpRequest, HttpResponse};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::services::outbox;
use crate::utils::normalize_wallet;
use crate::AppState;

// ── GET /players/{wallet}/onchain ────────────────────────────────────────────
// The signed records this wallet should send now. Player-authed: the calldata is
// harmless to anyone else (it always credits the player), but there is no reason
// to hand out another player's queue.
pub async fn pending(req: HttpRequest, state: web::Data<AppState>, path: web::Path<String>) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let live = state.chain.as_ref().map(|c| c.signed_records_live()).unwrap_or(false);
    let items = if live { outbox::pending_for(&state.db, &wallet).await } else { vec![] };
    HttpResponse::Ok().json(json!({ "live": live, "items": items }))
}

#[derive(Deserialize)]
pub struct SentBody {
    pub tx_hash: String,
}

// ── POST /players/{wallet}/onchain/{id}/sent ─────────────────────────────────
// The player's wallet sent the record. We note the hash and check back shortly so
// the bookkeeping (battle tx row, reward credit) lands without waiting for a sweep.
pub async fn sent(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<(String, Uuid)>,
    body: web::Json<SentBody>,
) -> HttpResponse {
    let (raw, id) = path.into_inner();
    let wallet = normalize_wallet(&raw);
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let hash = body.tx_hash.trim().to_lowercase();
    if hash.len() != 66 || !hash.starts_with("0x") || !hash[2..].chars().all(|c| c.is_ascii_hexdigit()) {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid transaction hash"}));
    }
    if !outbox::mark_player_sent(&state.db, id, &wallet, &hash).await {
        return HttpResponse::Ok().json(json!({"ok": true, "note": "already handled"}));
    }
    if let Some(chain) = state.chain.as_ref().cloned() {
        let db = state.db.clone();
        tokio::spawn(async move {
            // Celo blocks are ~1s; give the tx a moment, then once more before leaving
            // it to the worker.
            for wait in [8u64, 25] {
                tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
                if outbox::settle_id(&db, &chain, id, false).await == "landed" { break; }
            }
        });
    }
    HttpResponse::Ok().json(json!({"ok": true}))
}

// ── POST /players/{wallet}/onchain/{id}/relay ────────────────────────────────
// The client won't send this one itself (an external wallet, or its send failed),
// so the relay sends the same calldata now instead of after the grace period.
pub async fn relay(req: HttpRequest, state: web::Data<AppState>, path: web::Path<(String, Uuid)>) -> HttpResponse {
    let (raw, id) = path.into_inner();
    let wallet = normalize_wallet(&raw);
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let owns: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM onchain_outbox WHERE id = $1 AND wallet = $2)")
        .bind(id).bind(&wallet).fetch_one(&state.db).await.unwrap_or(false);
    if !owns {
        return HttpResponse::NotFound().json(json!({"error": "Not found"}));
    }
    if let Some(chain) = state.chain.as_ref().cloned() {
        let db = state.db.clone();
        tokio::spawn(async move {
            outbox::settle_id(&db, &chain, id, true).await;
        });
    }
    HttpResponse::Accepted().json(json!({"ok": true}))
}
