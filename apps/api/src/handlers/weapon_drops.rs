//! Weekly weapon drops.
//!
//! A drop is an (item, starts_at, ends_at) window. A plain drop only spotlights a
//! weapon that's in the shop anyway. An EXCLUSIVE drop is the only time its
//! weapon can be bought at all:
//!
//!   upcoming ─▶ teaser (`teaser_hours` before: a silhouette, no name)
//!            ─▶ live (on sale, limited stock; the last 24h is "last call")
//!            ─▶ ended (vaulted for good — owners keep it, with an edition badge)
//!
//! `exclusive_gate` is what makes that real: every purchase path (relay, gift)
//! asks it before charging. The shop also hides teased / vaulted exclusives, but
//! that is presentation; the gate is the rule.

use std::collections::HashMap;

use actix_web::{web, HttpRequest, HttpResponse};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

use crate::handlers::admin::verify_admin_token;
use crate::models::item::Item;
use crate::AppState;

/// The final stretch of a live drop that gets the "last call" treatment.
pub const LAST_CALL_HOURS: i64 = 24;
/// How long ahead of the reveal a new drop is teased, unless the admin says otherwise.
pub const DEFAULT_TEASER_HOURS: i32 = 24;

#[derive(FromRow, Clone)]
struct DropRow {
    id: Uuid,
    item_id: Uuid,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    exclusive: bool,
    teaser_hours: i32,
    edition: Option<i32>,
}

const DROP_COLS: &str = "id, item_id, starts_at, ends_at, exclusive, teaser_hours, edition";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    /// Scheduled, not yet teased.
    Upcoming,
    /// Inside the teaser window before the reveal.
    Teaser,
    Live,
    Ended,
}

pub fn phase(starts_at: DateTime<Utc>, ends_at: DateTime<Utc>, teaser_hours: i32, now: DateTime<Utc>) -> Phase {
    if now > ends_at {
        Phase::Ended
    } else if now >= starts_at {
        Phase::Live
    } else if now >= starts_at - Duration::hours(teaser_hours as i64) {
        Phase::Teaser
    } else {
        Phase::Upcoming
    }
}

/// Before the reveal the item is CLASSIFIED: what kind of thing it is and what it
/// costs, never what it is. The id stays (the client needs it for the silhouette).
fn redact(item: &Item) -> serde_json::Value {
    let mut v = serde_json::to_value(item).unwrap_or(serde_json::Value::Null);
    if let Some(o) = v.as_object_mut() {
        o.insert("name".into(), json!("Classified"));
        o.insert("description".into(), json!("Revealed when the drop goes live."));
        o.insert("weapon_stats".into(), serde_json::Value::Null);
    }
    v
}

// ── GET /weapon-drops/current ───────────────────────────────────────────────
// Public. The drop to show right now: the live one; else the NEXT one coming
// (soonest first — not the furthest, now that drops are scheduled weeks ahead);
// else the one that most recently ended.
pub async fn current(state: web::Data<AppState>) -> HttpResponse {
    let drop: Option<DropRow> = sqlx::query_as::<_, DropRow>(&format!(
        "SELECT {DROP_COLS} FROM weapon_drops
         ORDER BY CASE WHEN starts_at <= now() AND ends_at >= now() THEN 0
                       WHEN starts_at > now() THEN 1 ELSE 2 END,
                  CASE WHEN starts_at > now() THEN starts_at END ASC NULLS LAST,
                  starts_at DESC
         LIMIT 1"
    ))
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
    let ph = phase(drop.starts_at, drop.ends_at, drop.teaser_hours, now);
    // Teasing/redaction is an EXCLUSIVE-drop-only concept: a plain spotlight is
    // already an ordinary, always-purchasable shop item, so there is nothing to
    // hide before its window opens — it just isn't "current" yet (MarketplaceGrid
    // only shows this banner once active or teased).
    let teasing = drop.exclusive && ph == Phase::Teaser;
    let item_json = if drop.exclusive && matches!(ph, Phase::Upcoming | Phase::Teaser) {
        redact(&item)
    } else {
        serde_json::to_value(&item).unwrap_or(serde_json::Value::Null)
    };
    let teaser_at = drop.starts_at - Duration::hours(drop.teaser_hours as i64);
    HttpResponse::Ok().json(json!({
        "drop": {
            "id": drop.id,
            "starts_at": drop.starts_at.to_rfc3339(),
            "ends_at": drop.ends_at.to_rfc3339(),
            "teaser_at": teaser_at.to_rfc3339(),
            "active": ph == Phase::Live,
            "upcoming": matches!(ph, Phase::Upcoming | Phase::Teaser),
            "teaser": teasing,
            "ended": ph == Phase::Ended,
            "last_call": ph == Phase::Live && drop.ends_at - now <= Duration::hours(LAST_CALL_HOURS),
            "exclusive": drop.exclusive,
            "edition": drop.edition,
        },
        "item": item_json,
    }))
}

/// Can this item be bought right now, as far as drops are concerned?
/// `live` / `upcoming` are bool_or over the item's EXCLUSIVE drops (None = it has none).
pub fn gate_decision(live: Option<bool>, upcoming: Option<bool>) -> Result<(), &'static str> {
    match (live, upcoming) {
        (None, None) => Ok(()),           // not an exclusive drop weapon: ordinary shop item
        (Some(true), _) => Ok(()),        // its drop is live
        (_, Some(true)) => Err("This weapon is an upcoming drop. It goes on sale when the drop goes live."),
        _ => Err("This weapon was a limited drop and is now vaulted."),
    }
}

/// The rule every purchase path asks before taking money (see the module doc).
pub async fn exclusive_gate(db: &sqlx::PgPool, item_id: Uuid) -> Result<(), String> {
    let row: Result<(Option<bool>, Option<bool>), _> = sqlx::query_as(
        "SELECT bool_or(starts_at <= now() AND ends_at >= now()), bool_or(starts_at > now())
         FROM weapon_drops WHERE item_id = $1 AND exclusive",
    )
    .bind(item_id)
    .fetch_one(db)
    .await;
    match row {
        Ok((live, upcoming)) => gate_decision(live, upcoming).map_err(str::to_string),
        Err(e) => {
            // Fail CLOSED: an exclusive sold outside its window can't be taken back.
            tracing::error!("drop gate check failed for item {}: {}", item_id, e);
            Err("Couldn't check this item's availability. Try again.".to_string())
        }
    }
}

/// Per item with exclusive drops: "live" | "upcoming" | "vaulted", and its edition.
/// The shop hides upcoming/vaulted ones; inventories show the edition badge.
pub async fn item_drop_states(db: &sqlx::PgPool) -> HashMap<Uuid, (&'static str, Option<i32>)> {
    let rows: Vec<(Uuid, Option<bool>, Option<bool>, Option<i32>)> = sqlx::query_as(
        "SELECT item_id,
                bool_or(starts_at <= now() AND ends_at >= now()),
                bool_or(starts_at > now()),
                max(edition)
         FROM weapon_drops WHERE exclusive GROUP BY item_id",
    )
    .fetch_all(db)
    .await
    .unwrap_or_default();
    rows.into_iter()
        .map(|(id, live, upcoming, edition)| {
            let state = if live == Some(true) { "live" } else if upcoming == Some(true) { "upcoming" } else { "vaulted" };
            (id, (state, edition))
        })
        .collect()
}

#[derive(FromRow)]
struct DropWithItemRow {
    id: Uuid,
    item_id: Uuid,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    exclusive: bool,
    teaser_hours: i32,
    edition: Option<i32>,
    item_name: String,
}

// ── GET /admin/weapon-drops ──────────────────────────────────────────────────
pub async fn list(req: HttpRequest, state: web::Data<AppState>) -> HttpResponse {
    if let Err(resp) = verify_admin_token(&req) {
        return resp;
    }
    let rows = sqlx::query_as::<_, DropWithItemRow>(
        "SELECT d.id, d.item_id, d.starts_at, d.ends_at, d.exclusive, d.teaser_hours, d.edition,
                i.name AS item_name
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
                        "exclusive": d.exclusive, "teaser_hours": d.teaser_hours, "edition": d.edition,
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
    /// Sold ONLY during this window, vaulted after (default false — a plain
    /// spotlight on a weapon that's in the shop anyway, same as before this existed).
    #[serde(default)]
    pub exclusive: Option<bool>,
    /// Hours of teaser before the reveal (0-168, default 24).
    #[serde(default)]
    pub teaser_hours: Option<i32>,
}

// ── POST /admin/weapon-drops ─────────────────────────────────────────────────
// Scheduling next week's drop is inserting a row, not a redeploy. The weapon
// itself must already be registered (migration + forge script, same as any
// other item) before it can be picked here. Give an exclusive weapon a limited
// supply on its item row for the "N left" bar.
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
    let teaser_hours = body.teaser_hours.unwrap_or(DEFAULT_TEASER_HOURS);
    if !(0..=168).contains(&teaser_hours) {
        return HttpResponse::BadRequest().json(json!({"error": "teaser_hours must be 0-168"}));
    }
    let exclusive = body.exclusive.unwrap_or(false);

    let item_exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM items WHERE id = $1)")
        .bind(body.item_id)
        .fetch_one(&state.db)
        .await
        .unwrap_or(false);
    if !item_exists {
        return HttpResponse::BadRequest().json(json!({"error": "Item not found"}));
    }

    let row = sqlx::query_as::<_, DropRow>(&format!(
        "INSERT INTO weapon_drops (item_id, starts_at, ends_at, exclusive, teaser_hours, edition)
         VALUES ($1, $2, $3, $4, $5,
                 CASE WHEN $4 THEN (SELECT count(*) FROM weapon_drops WHERE exclusive)::int + 1 END)
         RETURNING {DROP_COLS}"
    ))
    .bind(body.item_id)
    .bind(body.starts_at)
    .bind(body.ends_at)
    .bind(exclusive)
    .bind(teaser_hours)
    .fetch_one(&state.db)
    .await;

    match row {
        Ok(d) => HttpResponse::Ok().json(json!({
            "id": d.id, "item_id": d.item_id,
            "starts_at": d.starts_at.to_rfc3339(), "ends_at": d.ends_at.to_rfc3339(),
            "exclusive": d.exclusive, "teaser_hours": d.teaser_hours, "edition": d.edition,
        })),
        Err(e) => {
            tracing::error!("create weapon drop failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── DELETE /admin/weapon-drops/:id ──────────────────────────────────────────
// Undo a mis-scheduled drop. Purchases already made against the item are
// untouched — this only removes the drop row (and with it, for an exclusive,
// the window it could be bought in).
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

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn t(h: i64) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 14, 18, 0, 0).unwrap() + Duration::hours(h)
    }

    #[test]
    fn a_drop_moves_upcoming_teaser_live_ended() {
        let (s, e) = (t(0), t(72));
        assert_eq!(phase(s, e, 24, t(-48)), Phase::Upcoming);
        assert_eq!(phase(s, e, 24, t(-24)), Phase::Teaser);
        assert_eq!(phase(s, e, 24, t(-1)), Phase::Teaser);
        assert_eq!(phase(s, e, 24, t(0)), Phase::Live);
        assert_eq!(phase(s, e, 24, t(72)), Phase::Live);
        assert_eq!(phase(s, e, 24, t(73)), Phase::Ended);
        assert_eq!(phase(s, e, 0, t(-1)), Phase::Upcoming); // no teaser at all
    }

    #[test]
    fn only_a_live_window_sells_an_exclusive() {
        assert!(gate_decision(None, None).is_ok());                    // ordinary item
        assert!(gate_decision(Some(true), Some(false)).is_ok());       // live
        assert!(gate_decision(Some(true), Some(true)).is_ok());        // live, with a rerun scheduled
        assert!(gate_decision(Some(false), Some(true)).unwrap_err().contains("upcoming"));
        assert!(gate_decision(Some(false), Some(false)).unwrap_err().contains("vaulted"));
    }
}
