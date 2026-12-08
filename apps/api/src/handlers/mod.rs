use actix_web::{web, HttpResponse};

pub mod players;
pub mod identity;
pub mod battles;
pub mod missions;
pub mod items;
pub mod gifts;
pub mod supplies;
pub mod notifications;
pub mod decay;
pub mod duels;
pub mod friends;
pub mod rewards;
pub mod ws;
pub mod arena_ws;
pub mod coop_ws;
pub mod chat;
pub mod chat_ws;
pub mod endless;
pub mod survival;
pub mod gauntlet;
pub mod seasons;
pub mod ledger;
pub mod debts;
pub mod gas;
pub mod onchain;
pub mod admin;
pub mod consistency;
pub mod client_errors;
pub mod push;
pub mod ambassadors;
pub mod campaigns;
pub mod groups;
pub mod weapon_drops;
pub mod multiplayer;

async fn health() -> HttpResponse {
    HttpResponse::Ok().finish()
}

// Deep readiness probe. Unlike `/health` above (which only proves the web process is
// accepting connections), this verifies the DATABASE is actually reachable — the thing
// every real request needs. Point external monitors (UptimeRobot) at this so a green
// check means "players can load", not just "the process is up". Deliberately NOT wired
// to the platform healthcheck: a transient DB blip returning 503 here should page a
// human, not make Railway restart a perfectly healthy process (a restart can't fix the
// DB anyway).
async fn ready(state: web::Data<crate::AppState>) -> HttpResponse {
    match sqlx::query("SELECT 1").execute(&state.db).await {
        Ok(_) => HttpResponse::Ok().json(serde_json::json!({ "status": "ready", "db": "up" })),
        Err(e) => {
            tracing::warn!("readiness check failed: db unreachable: {}", e);
            HttpResponse::ServiceUnavailable()
                .json(serde_json::json!({ "status": "degraded", "db": "down" }))
        }
    }
}

// Friendly root — this is a backend API, not a website, so hitting `/` in a browser
// used to 404 and look "down". Return a small alive message + where the real routes are.
async fn root() -> HttpResponse {
    HttpResponse::Ok().json(serde_json::json!({
        "service": "valor-api",
        "status": "ok",
        "message": "Valor API — OK. This is the backend for playvalor.app; there is no web page here.",
        "health": "/health",
    }))
}

pub fn configure_routes(cfg: &mut web::ServiceConfig) {
    cfg
        .route("/", web::get().to(root))
            .route("/client-errors", web::post().to(client_errors::report))
        .route("/health", web::get().to(health))
        // DB-aware readiness — external monitors should watch THIS, not /health.
        .route("/health/ready", web::get().to(ready))
        // Read-only self-audit; the cron fails its job when this reports trouble.
        .route("/health/consistency", web::post().to(consistency::run_consistency_check))
        .route("/push/vapid-public-key", web::get().to(push::vapid_public_key))
        .route("/notifications/daily-run", web::post().to(push::run_daily_sweep))
        .route("/relay-address", web::get().to(ledger::get_relay_address))
        .route("/withdraw-fee", web::get().to(ledger::get_withdraw_fee))
        // Which reward pools this server actually loaded — see get_pools.
        .route("/pools", web::get().to(ledger::get_pools))
        .route("/ws/battle", web::get().to(ws::battle_ws))
        .route("/ws/arena", web::get().to(arena_ws::arena_ws))
        .route("/ws/coop", web::get().to(coop_ws::coop_ws))
        .route("/ws/chat", web::get().to(chat_ws::chat_ws))
        // Public lobby snapshot: online players, live Face-Offs, open co-op parties.
        .route("/multiplayer/live", web::get().to(multiplayer::live))
        .service(
            web::scope("/identity")
                .route("/verify/{wallet}", web::get().to(identity::verify_identity))
                .route("/verified", web::post().to(identity::record_verification)),
        )
        .service(
            web::scope("/players")
                .route("", web::get().to(players::list_players))
                .route("", web::post().to(players::create_player))
                .route("/login", web::post().to(crate::auth::login))
                .route("/search", web::get().to(players::search_players))
                .route("/by-username/{username}", web::get().to(players::get_player_by_username))
                .route("/by-username/{username}/login-email", web::get().to(players::resolve_login_email))
                .route("/{wallet}", web::get().to(players::get_player))
                .route("/{wallet}/daily-claim", web::post().to(players::daily_claim))
                .route("/{wallet}/daily-claim-status", web::get().to(players::daily_claim_status))
                .route("/{wallet}/decay-check", web::post().to(players::decay_check))
                .route("/{wallet}", web::patch().to(players::update_player))
                .route("/{wallet}/identity", web::post().to(players::set_magic_identity))
                .route("/{wallet}/inventory", web::get().to(players::get_inventory))
                .route("/{wallet}/earn-cap", web::get().to(players::get_earn_cap))
                .route("/{wallet}/username-available/{username}", web::get().to(players::check_username))
                .route("/{wallet}/referrals", web::get().to(players::get_referrals))
                .route("/{wallet}/group", web::get().to(groups::get_my_group))
                .route("/{wallet}/group", web::post().to(groups::join))
                .route("/{wallet}/group", web::delete().to(groups::leave))
                .route("/{wallet}/face-off-rating", web::get().to(players::get_face_off_rating))
                .route("/{wallet}/achievements", web::get().to(players::get_achievements))
                .route("/{wallet}/achievements/check", web::post().to(players::check_achievements))
                .route("/{wallet}/inventory/{item_id}", web::patch().to(players::toggle_equip))
                .route("/{wallet}/battles", web::get().to(players::get_battles))
                .route("/{wallet}/freeze-decay", web::post().to(players::freeze_decay))
                .route("/{wallet}/ledger-summary", web::get().to(ledger::get_ledger_summary))
                .route("/{wallet}/transfer", web::post().to(ledger::transfer_out))
                .route("/{wallet}/transfer/quote", web::get().to(ledger::transfer_quote))
                .route("/{wallet}/debt", web::get().to(debts::get_debt))
                .route("/{wallet}/settle-debt", web::post().to(debts::settle_debt))
                .route("/{wallet}/gas-topup", web::post().to(gas::gas_topup))
                .route("/{wallet}/onchain", web::get().to(onchain::pending))
                .route("/{wallet}/onchain/{id}/sent", web::post().to(onchain::sent))
                .route("/{wallet}/onchain/{id}/relay", web::post().to(onchain::relay))
                .route("/{wallet}/push-subscription", web::post().to(push::subscribe))
                .route("/{wallet}/push-subscription", web::delete().to(push::unsubscribe))
                .route("/{wallet}/contact-email", web::get().to(players::get_contact_email_status))
                .route("/{wallet}/contact-email", web::post().to(players::set_contact_email))
                .route("/{wallet}/friends", web::get().to(friends::list_friends))
                .route("/{wallet}/friends/requests", web::get().to(friends::list_requests))
                .route("/{wallet}/friends/request", web::post().to(friends::send_request))
                .route("/{wallet}/friends/{other}/accept", web::post().to(friends::accept_request))
                .route("/{wallet}/friends/{other}", web::delete().to(friends::remove_friend))
                .route("/{wallet}/messages/unread-counts", web::get().to(chat::unread_counts))
                .route("/{wallet}/notifications", web::get().to(notifications::list))
                .route("/{wallet}/gifts", web::get().to(gifts::list_received))
                .route("/{wallet}/gifts/seen", web::post().to(gifts::mark_seen))
                .route("/{wallet}/supplies", web::get().to(supplies::get_supplies))
                .route("/{wallet}/supplies/buy", web::post().to(supplies::buy_pack))
                .route("/{wallet}/supplies/use", web::post().to(supplies::use_supply))
                .route("/{wallet}/notifications/seen", web::post().to(notifications::mark_seen))
                .route("/{wallet}/friends/{other}/messages", web::get().to(chat::list_messages))
                .route("/{wallet}/friends/{other}/messages", web::post().to(chat::send_message))
                .route("/{wallet}/friends/{other}/messages/read", web::post().to(chat::mark_read)),
        )
        .service(
            web::scope("/battles")
                .route("/bot/start", web::post().to(battles::start_bot_fight))
                .route("/bot/round", web::post().to(battles::bot_fight_round))
                .route("/fight/start", web::post().to(battles::start_live_fight))
                .route("/fight/complete", web::post().to(battles::complete_live_fight))
                .route("/pvp/complete", web::post().to(battles::complete_pvp_match))
                .route("/bounties/reconcile", web::post().to(battles::reconcile_first_clear_bounties))
                .route("/challenge", web::post().to(battles::challenge_player)),
        )
        .service(
            web::scope("/missions")
                .route("/active", web::get().to(missions::get_active_mission))
                .route("/deploy", web::post().to(missions::deploy_mission))
                .route("/{id}/collect", web::post().to(missions::collect_mission)),
        )
        .service(
            web::scope("/items")
                .route("", web::get().to(items::list_items))
                .route("/{id}/purchase", web::post().to(items::purchase_item))
                .route("/{id}/purchase-relay", web::post().to(items::purchase_item_relay))
                .route("/{id}/gift", web::post().to(gifts::gift_item)),
        )
        .service(
            web::scope("/duels")
                .route("", web::get().to(duels::list_duels))
                .route("", web::post().to(duels::create_duel))
                .route("/quick-match", web::get().to(duels::quick_match))
                .route("/{id}/accept", web::post().to(duels::accept_duel))
                .route("/{id}/resume", web::post().to(duels::resume_duel))
                .route("/{id}/submit", web::post().to(duels::submit_duel_score))
                .route("/{id}/cancel", web::post().to(duels::cancel_duel)),
        )
        .service(
            web::scope("/decay")
                .route("/run", web::post().to(decay::run_decay_sweep)),
        )
        .service(
            web::scope("/rewards")
                .route("/sign-claim", web::post().to(rewards::sign_engagement_claim)),
        )
        .service(
            web::scope("/endless")
                .route("/start", web::post().to(endless::start_endless))
                .route("/wave", web::post().to(endless::endless_wave))
                .route("/end", web::post().to(endless::end_endless))
                .route("/exit", web::post().to(endless::exit_endless))
                .route("/progress", web::get().to(endless::get_progress))
                .route("/board", web::get().to(endless::get_board))
                .route("/death", web::post().to(endless::record_death))
                .route("/score", web::post().to(endless::submit_score))
                .route("/leaderboard", web::get().to(endless::get_leaderboard)),
        )
        .service(
            web::scope("/survival")
                .route("/arm", web::post().to(survival::arm_session))
                .route("/rearm", web::post().to(survival::rearm)),
        )
        .service(
            web::scope("/gauntlet")
                .route("/start", web::post().to(gauntlet::start_run))
                .route("/submit", web::post().to(gauntlet::submit_run))
                .route("/leaderboard", web::get().to(gauntlet::leaderboard)),
        )
        .service(
            web::scope("/admin")
                .route("/login", web::post().to(admin::login))
                .route("/stats", web::get().to(admin::get_stats))
                .route("/onchain", web::get().to(admin::list_onchain))
                .route("/seasons", web::get().to(admin::list_seasons))
                .route("/seasons", web::post().to(admin::create_season))
                .route("/grants", web::post().to(admin::grant_rewards))
                .route("/seasons/{id}/end", web::post().to(admin::end_season))
                .route("/seasons/{id}", web::delete().to(admin::delete_season))
                .route("/seasons/{id}", web::patch().to(admin::update_season))
                .route("/seasons/{id}/reset-progress", web::post().to(admin::reset_season_progress))
                .route("/duels/{id}/void", web::post().to(duels::void_duel))
                .route("/seasons/{id}/fund", web::post().to(seasons::fund))
                .route("/seasons/{id}/payout-preview", web::get().to(seasons::payout_preview))
                .route("/seasons/{id}/payout", web::post().to(seasons::payout))
                .route("/referrals/retry", web::post().to(players::retry_referrals))
                .route("/character-claims/retry", web::post().to(players::retry_character_claims))
                .route("/ambassadors", web::get().to(ambassadors::admin_list))
                .route("/ambassadors", web::post().to(ambassadors::admin_create))
                .route("/ambassadors/{code}/active", web::post().to(ambassadors::admin_set_active))
                .route("/campaigns/referrals", web::get().to(campaigns::list))
                .route("/campaigns/referrals", web::post().to(campaigns::create))
                .route("/campaigns/referrals/{id}/fund", web::post().to(campaigns::fund))
                .route("/campaigns/referrals/{id}/payout-preview", web::get().to(campaigns::payout_preview))
                .route("/campaigns/referrals/{id}/payout", web::post().to(campaigns::payout))
                .route("/groups", web::get().to(groups::admin_list))
                .route("/groups", web::post().to(groups::admin_create))
                .route("/groups/seasons", web::get().to(groups::admin_seasons))
                .route("/seasons/{id}/payout-group", web::post().to(groups::set_payout_group))
                .route("/seasons/{id}/battle", web::post().to(groups::set_battle))
                .route("/weapon-drops", web::get().to(weapon_drops::list))
                .route("/weapon-drops", web::post().to(weapon_drops::create))
                .route("/weapon-drops/{id}", web::delete().to(weapon_drops::delete)),
        )
        .service(
            web::scope("/seasons")
                .route("/current", web::get().to(seasons::current))
                .route("/programs", web::get().to(seasons::programs))
                .route("/{id}/signup", web::post().to(seasons::signup))
                .route("/{id}/signup/{wallet}", web::get().to(seasons::signup_status)),
        )
        .service(
            web::scope("/campaigns")
                .route("/referrals/current", web::get().to(campaigns::current))
                .route("/referrals/all-time", web::get().to(campaigns::all_time)),
        )
        .service(
            web::scope("/weapon-drops")
                .route("/current", web::get().to(weapon_drops::current)),
        )
        .service(
            web::scope("/ambassadors")
                .route("/{code}", web::get().to(ambassadors::get_public)),
        )
        .service(
            web::scope("/groups")
                .route("", web::get().to(groups::list_public))
                .route("/{slug}", web::get().to(groups::get_group))
                .route("/{slug}/board", web::get().to(groups::board))
                .route("/{slug}/members", web::get().to(groups::members)),
        );
}
