use actix_cors::Cors;
use actix_web::{middleware::Logger, web, App, HttpServer};
use dashmap::DashMap;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::str::FromStr;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};
use uuid::Uuid;

mod auth;
mod gate;
mod handlers;
mod migrate;
mod models;
mod services;
mod utils;

#[derive(Clone)]
pub struct AppState {
    pub db:                sqlx::PgPool,
    pub rewards:           Option<services::rewards::RewardService>,
    pub chain:             Option<services::chain::ChainWriter>,
    pub push:              Option<services::push::PushService>,
    pub battle_limiter:    std::sync::Arc<services::rate_limiter::RateLimiter>,
    /// Run starts, per IP. Much looser than battle_limiter because a whole venue can sit behind one IP; the per-wallet cap is what actually bounds a single player.
    /// Character creation and verification recording, per IP. Raised for event week (SIGNUP_IP_LIMIT, default 60/min) so a hall on one Wi-Fi IP can onboard together.
    pub signup_ip_limiter: std::sync::Arc<services::rate_limiter::RateLimiter>,
    pub run_ip_limiter:    std::sync::Arc<services::rate_limiter::RateLimiter>,
    pub chat_limiter:      std::sync::Arc<services::rate_limiter::RateLimiter>,
    pub chat_hub:          services::chat_hub::ChatHub,
    pub game_server:       services::game_server::GameServerHandle,
    pub arena_server:      services::arena_server::ArenaServerHandle,
    pub coop_server:       services::coop_server::CoopServerHandle,
    pub ffa_server:        services::ffa_server::FfaServerHandle,
    pub live_fight_sessions: std::sync::Arc<DashMap<Uuid, services::battle::LiveFightSession>>,
    pub endless_sessions: std::sync::Arc<DashMap<Uuid, services::battle::EndlessSession>>,
    pub reconcile_running: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();

    // Sentry — optional, same "absent = disabled" convention as the rest of this
    // codebase's integrations (ChainWriter, PushService, ...). The guard must be
    // held for the whole process lifetime (dropping it flushes + disables the
    // client), so it's bound here and never touched again. sentry_tracing::layer()
    // below is added to the registry unconditionally — it's inert with no active
    // client, so ordering relative to this doesn't matter.
    let _sentry_guard = std::env::var("SENTRY_DSN").ok().map(|dsn| {
        sentry::init((
            dsn,
            sentry::ClientOptions {
                release: sentry::release_name!(),
                ..Default::default()
            },
        ))
    });

    tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::new(
            std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()),
        ))
        .with(tracing_subscriber::fmt::layer())
        .with(sentry_tracing::layer())
        .init();

    if _sentry_guard.is_none() {
        tracing::info!("Sentry disabled (SENTRY_DSN not set)");
    }

    let database_url = std::env::var("DATABASE_URL").expect("DATABASE_URL must be set");
    let connect_opts = PgConnectOptions::from_str(&database_url)
        .expect("Invalid DATABASE_URL")
        .statement_cache_capacity(0); // required for PgBouncer transaction-mode pooler
    let db = PgPoolOptions::new()
        .max_connections(20)
        .connect_with(connect_opts)
        .await?;

    // Apply any pending schema migrations BEFORE serving. Railway auto-deploys from main,
    // so this is what keeps a schema-dependent deploy from shipping ahead of its migration.
    // A failure aborts boot on purpose (better than serving on a half-migrated schema).
    migrate::run(&db).await?;

    let rewards = services::rewards::RewardService::from_env()
        .map_err(|e| tracing::warn!("Reward service disabled: {}", e))
        .ok();

    let chain = services::chain::ChainWriter::from_env();
    if chain.is_none() {
        tracing::info!("ChainWriter disabled (GAME_RECORD_CONTRACT not set)");
    }

    let push = services::push::PushService::from_env()
        .map_err(|e| tracing::info!("Push notifications disabled: {}", e))
        .ok();

    // Start event listener as a background task
    if let Some(listener) = services::event_listener::EventListener::from_env(db.clone()) {
        listener.spawn();
    } else {
        tracing::info!("Event listener disabled (MARKETPLACE_CONTRACT not set)");
    }

    // Rate limiter — shared across all workers via AppState (DashMap is Send + Sync).
    // Must be built ONCE here and cloned (Arc) into the closure below, not
    // reconstructed inside it — HttpServer::new's closure runs once per worker
    // thread, so a fresh RateLimiter::new() there gives every worker its own
    // independent bucket, silently multiplying the real limit by worker count.
    // battle_limiter: 10 requests / 60s per IP
    let battle_limiter = std::sync::Arc::new(services::rate_limiter::RateLimiter::new(10, 60));
    let run_ip_limit: u32 = std::env::var("RUN_START_IP_LIMIT").ok().and_then(|v| v.parse().ok()).unwrap_or(600);
    let run_ip_limiter = std::sync::Arc::new(services::rate_limiter::RateLimiter::new(run_ip_limit, 60));
    let signup_ip_limit: u32 = std::env::var("SIGNUP_IP_LIMIT").ok().and_then(|v| v.parse().ok()).unwrap_or(60);
    let signup_ip_limiter = std::sync::Arc::new(services::rate_limiter::RateLimiter::new(signup_ip_limit, 60));
    // chat_limiter: 20 messages / 60s per sender wallet — generous for real conversation,
    // enough to stop one wallet flooding the push/socket fan-out.
    let chat_limiter   = std::sync::Arc::new(services::rate_limiter::RateLimiter::new(20, 60));
    let chat_hub       = services::chat_hub::new_hub();
    let game_server    = services::game_server::GameServerHandle::spawn(db.clone());
    // The arena actor needs a full AppState to settle a finished match (stake
    // payout + XP/rank go through the same functions HTTP handlers use), but
    // it has to be spawned before AppState can exist (AppState names its own
    // handle). This cell is how it gets one anyway: empty at spawn time, set
    // once below after AppState is actually built. No match can end before
    // then — the WS route isn't even being served until `.bind().run()`.
    let arena_state_cell: std::sync::Arc<std::sync::OnceLock<AppState>> =
        std::sync::Arc::new(std::sync::OnceLock::new());
    let arena_server = services::arena_server::ArenaServerHandle::spawn(db.clone(), arena_state_cell.clone());
    // No AppState cell needed here (unlike arena_server above) — a co-op
    // party never settles a payout, so it never needs to reach back into
    // AppState at all. See coop_server.rs's module doc.
    let coop_server = services::coop_server::CoopServerHandle::spawn();
    // Free-for-all rounds: in-memory like co-op, nothing to settle afterwards.
    let ffa_server = services::ffa_server::FfaServerHandle::spawn();

    // Guards /battles/bounties/reconcile against pile-up: the GitHub Actions cron
    // fires it every 15 minutes regardless of whether the previous run finished, and
    // every settle_* call funnels through chain::ChainWriter's single `tx_lock` for
    // nonce ordering. One slow tick (a big backlog, an RPC hiccup) means every tick
    // after it queues up behind that same lock, compounding — which is exactly what
    // happened 2026-08-17: the reconcile endpoint went from healthy to a dead 90s
    // timeout on every single invocation for 13+ hours straight, with no way to tell
    // whether it had permanently wedged or would eventually drain the queue. Same
    // per-worker-instance trap as the rate limiter bug: this MUST be built once here
    // and cloned in, not constructed inside the HttpServer::new closure.
    let reconcile_running = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

    // In-progress live fights — server-issued tokens for the real-time earn loop.
    let live_fight_sessions: std::sync::Arc<DashMap<Uuid, services::battle::LiveFightSession>> =
        std::sync::Arc::new(DashMap::new());
    let endless_sessions: std::sync::Arc<DashMap<Uuid, services::battle::EndlessSession>> =
        std::sync::Arc::new(DashMap::new());

    // FRONTEND_ORIGIN: comma-separated list of allowed origins.
    // Defaults to production URL so deploys work without manual env var setup.
    // Always allows localhost for local dev.
    let raw_origins = std::env::var("FRONTEND_ORIGIN")
        .unwrap_or_else(|_| "https://playvalor.app,https://playvalor.vercel.app".into());
    let allowed_origins: Vec<String> = raw_origins
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let bind_addr = std::env::var("BIND_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into());
    tracing::info!("Starting Valor API on {}", bind_addr);
    tracing::info!("CORS allowed origins: {:?}", allowed_origins);

    // Built ONCE — every field is Clone (PgPool, Arcs, cheap handles), so each
    // worker below just clones this one value instead of re-assembling the
    // struct from a dozen captured pieces. Also what lets the arena actor
    // reach a real AppState after the fact (see arena_state_cell above).
    let app_state = AppState {
        db:             db.clone(),
        rewards:        rewards.clone(),
        chain:          chain.clone(),
        push:           push.clone(),
        battle_limiter: battle_limiter.clone(),
        run_ip_limiter: run_ip_limiter.clone(),
        signup_ip_limiter: signup_ip_limiter.clone(),
        chat_limiter:   chat_limiter.clone(),
        chat_hub:       chat_hub.clone(),
        game_server:    game_server.clone(),
        arena_server:   arena_server.clone(),
        coop_server:    coop_server.clone(),
        ffa_server:     ffa_server.clone(),
        live_fight_sessions: live_fight_sessions.clone(),
        endless_sessions: endless_sessions.clone(),
        reconcile_running: reconcile_running.clone(),
    };
    let _ = arena_state_cell.set(app_state.clone());

    // Runs decay/reconcile/consistency/daily-notify on in-process timers so they
    // no longer depend on GitHub Actions' scheduler firing at all — see
    // services::scheduler's module doc for why.
    services::scheduler::spawn(app_state.clone());

    HttpServer::new(move || {
        let origins = allowed_origins.clone();
        let cors = Cors::default()
            .allowed_origin_fn(move |origin, _req_head| {
                let s = origin.to_str().unwrap_or("");
                s.starts_with("http://localhost:")
                    || s.starts_with("https://localhost:")
                    || origins.iter().any(|o| s == o.as_str())
            })
            .allow_any_method()
            .allow_any_header()
            .max_age(3600);

        App::new()
            .app_data(web::Data::new(app_state.clone()))
            // Innermost, so CORS headers still wrap its refusals.
            .wrap(actix_web::middleware::from_fn(gate::enforce))
            .wrap(Logger::default())
            .wrap(cors)
            .wrap(sentry_actix::Sentry::new())
            .configure(handlers::configure_routes)
    })
    .bind(&bind_addr)?
    .run()
    .await?;

    Ok(())
}
