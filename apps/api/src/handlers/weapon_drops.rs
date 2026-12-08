use actix_web::{web, HttpRequest, HttpResponse};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

use crate::handlers::admin::verify_admin_token;
use crate::models::item::Item;
use crate::AppState;

#[derive(FromRow)]
struct DropRow {
    id: Uuid,
    item_id: Uuid,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
}

// ── GET /weapon-drops/current ───────────────────────────────────────────────
// Public. The weapon drop that's live right now, falling back to the most
// recently started one so a drop that just rotated out keeps showing instead
// of going blank. Mirrors campaigns::current.
pub async fn current(state: web::Data<AppState>) -> HttpResponse {
    let drop: Option<DropRow> = sqlx::query_as::<_, DropRow>(
        "SELECT id, item_id, starts_at, ends_at FROM weapon_drops
         ORDER BY (starts_at <= now() AND ends_at >= now()) DESC, starts_at DESC
         LIMIT 1",
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(drop) = drop else {
        return HttpResponse::Ok().json(json!({ "drop": null, "item": null }));
    };

    let item = sqlx::query_as::<_, Item>("SELECT * FROM items WHERE id = $1")
        .bind(drop.item_id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();

    let Some(item) = item else {
        // The item behind a scheduled drop was removed from the catalog —
        // treat it the same as no drop rather than erroring the page out.
        return HttpResponse::Ok().json(json!({ "drop": null, "item": null }));
    };

    let now = Utc::now();
    HttpResponse::Ok().json(json!({
        "drop": {
            "id": drop.id,
            "starts_at": drop.starts_at.to_rfc3339(),
            "ends_at": drop.ends_at.to_rfc3339(),
            "active": drop.starts_at <= now && drop.ends_at >= now,
            "upcoming": drop.starts_at > now,
            "ended": drop.ends_at < now,
        },
        "item": item,
    }))
}

#[derive(FromRow)]
struct DropWithItemRow {
    id: Uuid,
    item_id: Uuid,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    item_name: String,
}

// ── GET /admin/weapon-drops ──────────────────────────────────────────────────
pub async fn list(req: HttpRequest, state: web::Data<AppState>) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) {
        return resp;
    }
    let rows = sqlx::query_as::<_, DropWithItemRow>(
        "SELECT d.id, d.item_id, d.starts_at, d.ends_at, i.name AS item_name
         FROM weapon_drops d JOIN items i ON i.id = d.item_id
         ORDER BY d.starts_at DESC",
    )
    .fetch_all(&state.db)
    .await;

    match rows {
        Ok(rows) => HttpResponse::Ok().json(
            rows.iter()
                .map(|d| {
                    json!({
                        "id": d.id, "item_id": d.item_id, "item_name": d.item_name,
                        "starts_at": d.starts_at.to_rfc3339(), "ends_at": d.ends_at.to_rfc3339(),
                    })
                })
                .collect::<Vec<_>>(),
        ),
        Err(e) => {
            tracing::error!("list weapon drops failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

#[derive(Deserialize)]
pub struct CreateDropRequest {
    pub item_id: Uuid,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
}

// ── POST /admin/weapon-drops ─────────────────────────────────────────────────
// Scheduling next week's drop is inserting a row, not a redeploy. The weapon
// itself must already be registered (migration + forge script, same as any
// other item) before it can be picked here.
pub async fn create(
    req: HttpRequest,
    state: web::Data<AppState>,
    body: web::Json<CreateDropRequest>,
) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) {
        return resp;
    }
    if body.ends_at <= body.starts_at {
        return HttpResponse::BadRequest().json(json!({"error": "Drop must end after it starts"}));
    }

    let item_exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM items WHERE id = $1)")
        .bind(body.item_id)
        .fetch_one(&state.db)
        .await
        .unwrap_or(false);
    if !item_exists {
        return HttpResponse::BadRequest().json(json!({"error": "Item not found"}));
    }

    let row = sqlx::query_as::<_, DropRow>(
        "INSERT INTO weapon_drops (item_id, starts_at, ends_at) VALUES ($1, $2, $3)
         RETURNING id, item_id, starts_at, ends_at",
    )
    .bind(body.item_id)
    .bind(body.starts_at)
    .bind(body.ends_at)
    .fetch_one(&state.db)
    .await;

    match row {
        Ok(d) => HttpResponse::Ok().json(json!({
            "id": d.id, "item_id": d.item_id,
            "starts_at": d.starts_at.to_rfc3339(), "ends_at": d.ends_at.to_rfc3339(),
        })),
        Err(e) => {
            tracing::error!("create weapon drop failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── DELETE /admin/weapon-drops/:id ──────────────────────────────────────────
// Undo a mis-scheduled drop. Purchases already made against the item are
// untouched — this only removes the spotlight row.
pub async fn delete(req: HttpRequest, state: web::Data<AppState>, path: web::Path<Uuid>) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) {
        return resp;
    }
    let result = sqlx::query("DELETE FROM weapon_drops WHERE id = $1")
        .bind(path.into_inner())
        .execute(&state.db)
        .await;

    match result {
        Ok(r) if r.rows_affected() > 0 => HttpResponse::Ok().json(json!({"success": true})),
        Ok(_) => HttpResponse::NotFound().json(json!({"error": "Drop not found"})),
        Err(e) => {
            tracing::error!("delete weapon drop failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}
