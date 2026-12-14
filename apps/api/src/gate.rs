//! The front door: what a request must prove before any handler sees it.
//!
//! Deny by default. Every request that changes something needs a signed player
//! session AND a GoodDollar-whitelisted wallet, unless its route is listed below
//! with the reason it is safe without one. Players who were already in the game
//! when this arrived are excused the whitelist, never the session. A new route is therefore gated the
//! moment it is registered; opening it up is a deliberate edit here.
//!
//! This proves WHO is calling. Handlers that take a wallet in the request body
//! still have to match it against the session (`auth::verify_player_token`);
//! wallets in the path are matched here.

use actix_web::{
    body::{EitherBody, MessageBody},
    dev::{ServiceRequest, ServiceResponse},
    http::Method,
    middleware::Next,
    web, Error, HttpResponse,
};
use serde_json::json;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    /// No session needed: the route carries its own proof (see `gate_for`).
    Open,
    /// A signed session for the wallet; verification not required.
    Session,
    /// A signed session AND GoodDollar-whitelisted (or grandfathered). The default.
    Verified,
}

pub fn gate_for(method: &Method, path: &str) -> Gate {
    // Reads change nothing. Private reads check the session in their handler.
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Gate::Open;
    }
    let seg: Vec<&str> = path.strip_prefix('/').unwrap_or(path).split('/').collect();
    match seg.as_slice() {
        // Signing in is how a session is obtained.
        ["players", "login"] => Gate::Open,
        // Crash reports, including from pages that died before signing in.
        ["client-errors"] => Gate::Open,
        // Only reports and finishes an approval GoodDollar made; newcomers have no session.
        ["identity", "sync"] => Gate::Open,

        // Carry an unguessable id the server only issued to a verified session, so a
        // run in progress is never lost to an expired token.
        ["endless", "wave"] | ["endless", "exit"] => Gate::Open,
        ["gauntlet", "submit"] => Gate::Open,
        ["duels", _, "submit"] => Gate::Open,

        // A duel stake may already have left the player's wallet when this arrives, and
        // refusing it here would strand it. The handler checks identity and refunds.
        ["duels"] | ["duels", _, "accept"] => Gate::Open,

        // The wallet's own money, proved by its permit signature or its own
        // transaction. Never refused for verification: that could trap or strand funds.
        // A gift is the same proof for its on-chain branch (permit + EIP-712 Gift
        // signature, or the sender's own mined tx) — the handler itself falls back
        // to a session check only for its off-chain branch (gift_item in gifts.rs).
        ["players", _, "transfer"]
        | ["players", _, "settle-debt"]
        | ["players", _, "supplies", "buy"]
        | ["items", _, "purchase-relay"]
        | ["items", _, "gift"]
        | ["survival", "arm"] => Gate::Open,

        // Their own credentials: admin token, cron secret, trusted-server secret.
        ["admin", ..]
        | ["decay", "run"]
        | ["health", "consistency"]
        | ["notifications", "daily-run"]
        | ["battles", "bounties", "reconcile"]
        | ["battles", "pvp", "complete"] => Gate::Open,

        // Housekeeping on your own account, plus finishing or backing out of
        // something already started. A lapsed player must still be able to do these.
        ["players", _, "push-subscription"]
        | ["players", _, "notifications", "seen"]
        | ["players", _, "gifts", "seen"]
        | ["players", _, "friends", _, "messages", "read"]
        | ["players", _, "inventory", _]
        | ["players", _, "contact-email"]
        | ["players", _, "identity"]
        | ["players", _, "daily-claim"]
        | ["players", _, "decay-check"]
        | ["players", _, "onchain", _, "sent"]
        | ["players", _, "onchain", _, "relay"]
        | ["duels", _, "resume"]
        | ["duels", _, "cancel"] => Gate::Session,
        ["players", _, "friends", _] | ["players", _, "group"] if *method == Method::DELETE => {
            Gate::Session
        }

        _ => Gate::Verified,
    }
}

/// The wallet named by a `/players/{wallet}/...` path.
fn path_wallet(path: &str) -> Option<&str> {
    let mut seg = path.strip_prefix('/')?.split('/');
    if seg.next()? != "players" {
        return None;
    }
    seg.next().filter(|w| !w.is_empty() && *w != "login")
}

/// The refusal for a session-bearing request, or None to let it through.
async fn refusal(req: &ServiceRequest, gate: Gate) -> Option<HttpResponse> {
    let wallet = match crate::auth::session_wallet(req.request()) {
        Ok(w) => w,
        Err(resp) => return Some(resp),
    };
    if crate::services::fraud_blocklist::is_blocked_str(&wallet) {
        return Some(HttpResponse::Forbidden().json(json!({"error": "This wallet is blocked"})));
    }
    if let Some(named) = path_wallet(req.path()) {
        if crate::utils::normalize_wallet(named) != wallet {
            return Some(HttpResponse::Forbidden().json(json!({"error": "Session does not match this wallet"})));
        }
    }
    if gate == Gate::Verified {
        use crate::handlers::identity::{refuse_if_unverified, refuse_unverified_newcomer};
        return match req.app_data::<web::Data<crate::AppState>>() {
            Some(state) => refuse_unverified_newcomer(&state.db, &wallet).await,
            None => refuse_if_unverified(&wallet).await,
        };
    }
    None
}

pub async fn enforce<B: MessageBody>(
    req: ServiceRequest,
    next: Next<B>,
) -> Result<ServiceResponse<EitherBody<B>>, Error> {
    let gate = gate_for(req.method(), req.path());
    if gate != Gate::Open {
        if let Some(resp) = refusal(&req, gate).await {
            return Ok(req.into_response(resp).map_into_right_body());
        }
    }
    Ok(next.call(req).await?.map_into_left_body())
}

#[cfg(test)]
mod tests {
    use super::*;
    use actix_web::{middleware::from_fn, test as actix_test, App};

    #[test]
    fn anything_not_listed_needs_a_verified_session() {
        for path in [
            "/players", "/players/0xabc", "/battles/fight/start", "/battles/fight/complete",
            "/endless/start", "/endless/death", "/gauntlet/start", "/survival/rearm",
            "/missions/deploy", "/missions/123/collect", "/identity/verified",
            "/players/0xabc/gas-topup", "/players/0xabc/friends/request",
            "/players/0xabc/group", "/seasons/1/signup", "/some/route/added/next/year",
        ] {
            assert_eq!(gate_for(&Method::POST, path), Gate::Verified, "{path}");
        }
        assert_eq!(gate_for(&Method::PATCH, "/players/0xabc"), Gate::Verified);
    }

    #[test]
    fn money_and_in_progress_reports_are_never_refused_at_the_door() {
        for path in ["/players/0xabc/transfer", "/duels", "/duels/1/accept", "/endless/wave", "/items/1/purchase-relay", "/items/1/gift"] {
            assert_eq!(gate_for(&Method::POST, path), Gate::Open, "{path}");
        }
    }

    #[test]
    fn leaving_is_allowed_without_verification_but_joining_is_not() {
        assert_eq!(gate_for(&Method::DELETE, "/players/0xabc/group"), Gate::Session);
        assert_eq!(gate_for(&Method::POST, "/players/0xabc/group"), Gate::Verified);
    }

    #[actix_web::test]
    async fn a_request_with_no_session_never_reaches_a_handler() {
        unsafe { std::env::set_var("PLAYER_JWT_SECRET", "test-secret"); }
        // No AppState is registered: reaching any handler would answer 500, not 401.
        let app = actix_test::init_service(
            App::new().wrap(from_fn(enforce)).configure(crate::handlers::configure_routes),
        )
        .await;
        for path in ["/players", "/battles/fight/start", "/endless/start", "/endless/death", "/missions/deploy", "/identity/verified"] {
            let res = actix_test::call_service(&app, actix_test::TestRequest::post().uri(path).to_request()).await;
            assert_eq!(res.status(), 401, "{path}");
        }
    }
}
