use actix_web::{web, HttpRequest, HttpResponse};
use chrono::Utc;
use ethers::types::Address;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::handlers::identity::check_gooddollar_whitelisted;
use crate::handlers::ledger::{record_ubi_claim, DailyClaimLedgerBody};
use crate::utils::{is_valid_wallet, normalize_wallet};
use crate::AppState;

// ── PATCH /players/:wallet ────────────────────────────────────────────────────
/// COSMETIC / IDENTITY FIELDS ONLY.
///
/// Requires a player session (see `crate::auth::verify_player_token`) matching the
/// path wallet, but must still never accept a field that decides progression or
/// money — defense in depth against a leaked/stolen session, not just anyone. It
/// previously took `rank`, `last_active`, `decay_status` and `decay_frozen_until`,
/// which meant an unauthenticated caller could hand themselves Diamond (4
/// rank-ups' worth of G$), demote another player, or dodge decay forever:
///
///     PATCH /players/0x<anyone> {"rank":"Diamond","last_active":"<now>"}
///
/// No client ever sent any of them (the only PATCH bodies are username,
/// character_customization, character_class/name/confirmed, and inventory `equipped`),
/// so they were pure attack surface. Rank is owned by award_player, last_active by the
/// fight paths, and decay by the decay sweep + POST /freeze-decay, which checks that
/// the player actually owns a shield. Keep it that way: do not re-add a progression
/// field here even now that the route is authenticated.
#[derive(Deserialize)]
pub struct UpdatePlayerRequest {
    pub username:                Option<String>,
    pub display_name:            Option<String>,
    pub character_customization: Option<serde_json::Value>,
    // Confirm-your-class: reconstructed players confirm/re-pick class + name here.
    pub character_class:         Option<String>,
    pub character_name:          Option<String>,
    pub character_confirmed:     Option<bool>,
}

pub async fn update_player(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
    body: web::Json<UpdatePlayerRequest>,
) -> HttpResponse {
    let ip = req.connection_info().realip_remote_addr().unwrap_or("unknown").to_string();
    if !state.battle_limiter.check(&format!("update_player:{}", ip)) {
        return HttpResponse::TooManyRequests()
            .json(json!({"error": "Too many requests. Slow down."}));
    }

    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    // Validate username uniqueness if provided
    if let Some(ref uname) = body.username {
        if uname.len() < 3 || uname.len() > 20 {
            return HttpResponse::BadRequest().json(json!({"error": "Username must be 3–20 characters"}));
        }
        let taken: Option<(String,)> = sqlx::query_as(
            "SELECT wallet_address FROM players WHERE username = $1 AND wallet_address != $2",
        )
        .bind(uname)
        .bind(&wallet)
        .fetch_optional(&state.db)
        .await
        .unwrap_or(None);

        if taken.is_some() {
            return HttpResponse::Conflict().json(json!({"error": "Username already taken"}));
        }
    }

    let result = sqlx::query_as::<_, crate::models::player::Player>(
        "UPDATE players
         SET
           username                = COALESCE($1, username),
           display_name            = COALESCE($2, display_name),
           character_customization = COALESCE($3, character_customization),
           character_class         = COALESCE($5, character_class),
           character_name          = COALESCE($6, character_name),
           character_confirmed     = COALESCE($7, character_confirmed)
         WHERE wallet_address = $4
         RETURNING *",
    )
    .bind(&body.username)
    .bind(&body.display_name)
    .bind(body.character_customization.as_ref().map(|v| sqlx::types::Json(v.clone())))
    .bind(&wallet)
    .bind(&body.character_class)
    .bind(&body.character_name)
    .bind(body.character_confirmed)
    .fetch_optional(&state.db)
    .await;

    match result {
        Ok(Some(player)) => HttpResponse::Ok().json(player),
        Ok(None) => HttpResponse::NotFound().json(json!({"error": "Player not found"})),
        Err(e) => {
            tracing::error!("Failed to update player: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── GET /players/:wallet/username-available ───────────────────────────────────
pub async fn check_username(
    state: web::Data<AppState>,
    path: web::Path<(String, String)>,
) -> HttpResponse {
    let (wallet, username) = path.into_inner();
    if username.len() < 3 || username.len() > 20 {
        return HttpResponse::Ok().json(json!({"available": false, "reason": "Username must be 3–20 characters"}));
    }

    let taken: Option<(String,)> = sqlx::query_as(
        "SELECT wallet_address FROM players WHERE username = $1 AND wallet_address != $2",
    )
    .bind(&username)
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    HttpResponse::Ok().json(json!({"available": taken.is_none()}))
}

pub async fn get_player(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());

    let result = sqlx::query_as::<_, crate::models::player::Player>(
        "SELECT * FROM players WHERE wallet_address = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await;

    match result {
        Ok(Some(player)) => HttpResponse::Ok().json(player),
        Ok(None) => HttpResponse::NotFound().json(json!({"error": "Player not found"})),
        Err(e) => {
            tracing::error!("DB error: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

pub async fn daily_claim(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
    body: Option<web::Json<DailyClaimLedgerBody>>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let now = Utc::now();
    let cutoff = now - chrono::Duration::hours(24);

    // Check last claim
    let last: Option<(chrono::DateTime<Utc>,)> = sqlx::query_as(
        "SELECT last_claimed_at FROM daily_claims WHERE wallet_address = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    if let Some((last_claimed,)) = last {
        if last_claimed > cutoff {
            return HttpResponse::TooManyRequests().json(json!({
                "error": "Already claimed today",
                "next_claim_at": last_claimed + chrono::Duration::hours(24)
            }));
        }
    }

    // Upsert daily claim record
    let upsert_result = sqlx::query(
        "INSERT INTO daily_claims (wallet_address, last_claimed_at)
         VALUES ($1, $2)
         ON CONFLICT (wallet_address) DO UPDATE SET last_claimed_at = $2",
    )
    .bind(&wallet)
    .bind(now)
    .execute(&state.db)
    .await;

    if upsert_result.is_err() {
        return HttpResponse::InternalServerError().json(json!({"error": "Failed to record claim"}));
    }

    // Update last_active
    let _ = sqlx::query(
        "UPDATE players SET last_active = $1 WHERE wallet_address = $2",
    )
    .bind(now)
    .bind(&wallet)
    .execute(&state.db)
    .await;

    if let Some(body) = body {
        record_ubi_claim(&state.db, &wallet, &body).await;
    }

    HttpResponse::Ok().json(json!({
        "success": true,
        "next_claim_at": now + chrono::Duration::hours(24)
    }))
}

pub async fn decay_check(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let now = Utc::now();

    let player_result = sqlx::query_as::<_, crate::models::player::Player>(
        "SELECT * FROM players WHERE wallet_address = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await;

    let player = match player_result {
        Ok(Some(p)) => p,
        Ok(None) => return HttpResponse::NotFound().json(json!({"error": "Player not found"})),
        Err(_) => return HttpResponse::InternalServerError().finish(),
    };

    // Check if decay is frozen
    if let Some(frozen_until) = player.decay_frozen_until {
        if frozen_until > now {
            return HttpResponse::Ok().json(json!({"decay_status": "none", "frozen": true}));
        }
    }

    let hours_inactive = (now - player.last_active).num_hours();
    let new_status = if hours_inactive >= 72 {
        "active"
    } else if hours_inactive >= 48 {
        "warning"
    } else {
        "none"
    };

    // Penalize if active decay — downgrade rank
    if new_status == "active" && player.decay_status != "active" {
        let _ = sqlx::query(
            "UPDATE players SET decay_status = $1, rank = CASE
                WHEN rank = 'Diamond' THEN 'Platinum'
                WHEN rank = 'Platinum' THEN 'Gold'
                WHEN rank = 'Gold' THEN 'Silver'
                WHEN rank = 'Silver' THEN 'Bronze'
                ELSE rank
             END WHERE wallet_address = $2",
        )
        .bind(new_status)
        .bind(&wallet)
        .execute(&state.db)
        .await;
    } else if new_status != player.decay_status.as_str() {
        let _ = sqlx::query("UPDATE players SET decay_status = $1 WHERE wallet_address = $2")
            .bind(new_status)
            .bind(&wallet)
            .execute(&state.db)
            .await;
    }

    HttpResponse::Ok().json(json!({"decay_status": new_status, "hours_inactive": hours_inactive}))
}

// ── POST /players/:wallet/identity ────────────────────────────────────────────
// Backfills the Magic login identity for an EXISTING player on sign-in, so returning
// users (who never re-run onboarding) also get captured. UPDATE-only — never creates a
// row. Requires a player session matching the path wallet.
#[derive(Deserialize)]
pub struct MagicIdentityBody {
    pub email:  Option<String>,
    pub issuer: Option<String>,
}

pub async fn set_magic_identity(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
    body: web::Json<MagicIdentityBody>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let _ = sqlx::query(
        "UPDATE players SET magic_email = COALESCE($1, magic_email),
                            magic_issuer = COALESCE($2, magic_issuer)
         WHERE wallet_address = $3",
    )
    .bind(&body.email).bind(&body.issuer).bind(&wallet)
    .execute(&state.db).await;
    HttpResponse::Ok().json(json!({"ok": true}))
}

// ── GET /players/:wallet/contact-email ─────────────────────────────────────────
/// A wallet-only account (signed up by connecting an external wallet, never
/// Magic) has no `magic_email` — that column means "a real Magic OTP login
/// exists for this wallet", which can never be true for one that isn't
/// Magic-minted (see resolve_login_email). `contact_email` is a deliberately
/// separate, support/lookup-only field for exactly those accounts.
///
/// Returns only whether one is on file, never the address itself. Requires a
/// player session matching the path wallet regardless, since a bool alone is
/// still zero reason to open it up.
pub async fn get_contact_email_status(
    req:   HttpRequest,
    state: web::Data<AppState>,
    path:  web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let has: Option<(bool,)> = sqlx::query_as(
        "SELECT (contact_email IS NOT NULL) FROM players WHERE wallet_address = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    HttpResponse::Ok().json(json!({"has_contact_email": has.map(|(b,)| b).unwrap_or(false)}))
}

// ── POST /players/:wallet/contact-email ────────────────────────────────────────
#[derive(Deserialize)]
pub struct ContactEmailBody {
    pub email: String,
}

pub async fn set_contact_email(
    req:   HttpRequest,
    state: web::Data<AppState>,
    path:  web::Path<String>,
    body:  web::Json<ContactEmailBody>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }
    let email = body.email.trim();
    if email.is_empty() || email.len() > 254 || !email.contains('@') {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid email address"}));
    }

    let updated = sqlx::query("UPDATE players SET contact_email = $1 WHERE wallet_address = $2")
        .bind(email)
        .bind(&wallet)
        .execute(&state.db)
        .await;

    match updated {
        Ok(r) if r.rows_affected() > 0 => HttpResponse::Ok().json(json!({"ok": true})),
        Ok(_) => HttpResponse::NotFound().json(json!({"error": "Player not found"})),
        Err(e) => {
            tracing::error!("set contact email failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── POST /players ─────────────────────────────────────────────────────────────
#[derive(Deserialize)]
pub struct CreatePlayerRequest {
    pub wallet_address:          String,
    pub play_style:              String,
    pub avatar:                  Option<String>,
    pub character_name:          String,
    pub username:                Option<String>,
    pub display_name:            Option<String>,
    pub character_class:         Option<String>,
    pub character_customization: Option<serde_json::Value>,
    pub attack_stat:             Option<i32>,
    pub defense_stat:            Option<i32>,
    pub speed_stat:              Option<i32>,
    // Magic login identity — lets us see when one PERSON has multiple wallets
    // (email vs Google login, Safari-ITP re-issues). Same email across wallets = same
    // person. Optional; captured from magic.user.getInfo() at sign-in.
    pub magic_email:             Option<String>,
    pub magic_issuer:            Option<String>,
    /// Wallet of the player who referred this one, if any. Attribution is best
    /// effort on the client (cookie, storage, or the onboarding field), so this
    /// is untrusted input and every guard lives server-side.
    pub referred_by:             Option<String>,
}

/// Whole G$ paid to a player whose referral completes onboarding.
/// 2026-08-25: referrals stopped paying G$ directly on signup (see credit_referral).
/// A flat per-signup amount was the whole exploit surface for the 2026-08-16 farming
/// bot — free money for every fake account a script could mint. Payout is now
/// campaign-only: an admin funds a `referral_campaigns` prize pool and pays it out
/// top-heavy across the campaign's leaderboard at close, the same rail seasons use
/// (`seasons::payout_split`). A referral is still recorded immediately and for free
/// (no play required, no automatic money), which is what makes it a growth lever —
/// it just no longer mints G$ on its own.

/// Max referrals one wallet may be credited in a rolling 24h window — see
/// credit_referral for why this exists alongside the identity gate. Raised
/// 20 -> 50 on 2026-08-25 now that a referral no longer pays out on its own: the
/// cap's job is purely anti-bot volume control (an enthusiastic streamer bringing
/// in real fans in a day vs. a bot farm), not loss-limiting a per-referral payout
/// that no longer exists.
const REFERRAL_DAILY_CAP: i64 = 50;

/// Record a referral, once, for bringing in a newly created player. Never paused —
/// see the note above REFERRAL_DAILY_CAP: recording costs the pool nothing, so
/// there is nothing here an emergency stop needs to gate. What used to be gated
/// (see git history) was the automatic G$ payout this function no longer performs.
///
/// Called AFTER the player row exists. In the WEB edition that is the point at which
/// the referred wallet has already passed the GoodDollar whitelist gate in
/// onboarding, so a recorded referral means a verified human, not just a signup.
///
/// The first guard below is what actually proves that. A wallet stored as a
/// non-earning edition (rows from before signup stopped reading one) is excluded from
/// ever claiming a referral slot: nothing there should ever be worth farming.
///
/// Every guard is here rather than on the client: the client supplies the
/// referrer and cannot be trusted with who gets credited.
async fn credit_referral(state: &AppState, referred: &str, referrer_raw: &str) {
    // An ambassador code stands in for the ambassador's wallet.
    let resolved = crate::handlers::ambassadors::resolve_code(&state.db, referrer_raw).await;
    let referrer = normalize_wallet(resolved.as_deref().unwrap_or(referrer_raw));
    if !is_valid_wallet(&referrer) || referrer == referred {
        return;
    }

    // Ground-truth GoodDollar check, not the `edition` column. `wallet_earns`
    // below only reads a flag stored on the row, and `POST /players` has no auth,
    // so a script can create as many rows as it wants with no identity ever proven.
    // Exploited 2026-08-16: 13k+ bot-created wallets with `referred_by` set to
    // 3 attacker wallets drained 93.5k G$ in referral_reward before this
    // landed. The whole point of paying a referral is buying a verified
    // human, so check that directly instead of trusting a self-reported flag.
    if !check_gooddollar_whitelisted(referred).await.unwrap_or(false) {
        tracing::warn!(
            "referral skipped: {} is not GoodDollar-whitelisted (referrer {})",
            referred, referrer,
        );
        return;
    }

    // Neither side may be a non-earning row.
    //
    // The REFERRED player: no gate passed, nothing proven, nothing paid. The
    // REFERRER is simpler — their row does not pay real money, so there is nothing
    // to credit them with.
    //
    // Checked before the `referrals` row is claimed on purpose. Claiming first and
    // paying nothing would burn the one-per-referred-wallet slot, leaving a player
    // who later joins properly permanently unable to credit anyone.
    if !crate::services::edition::wallet_earns(&state.db, referred).await {
        tracing::info!(
            "referral skipped: {} is a non-earning player, no identity gate passed",
            referred,
        );
        return;
    }
    if !crate::services::edition::wallet_earns(&state.db, &referrer).await {
        tracing::info!("referral skipped: referrer {} is a non-earning player", referrer);
        return;
    }

    // The referrer must be a real player. Otherwise any address could be named
    // and paid, including one the referred user controls.
    let exists: Option<(String,)> =
        sqlx::query_as("SELECT wallet_address FROM players WHERE wallet_address = $1")
            .bind(&referrer)
            .fetch_optional(&state.db)
            .await
            .unwrap_or(None);
    if exists.is_none() {
        return;
    }

    // Independent of the identity gate above: no wallet gets credited more than
    // REFERRAL_DAILY_CAP referrals in a rolling 24h window, however it got past
    // GoodDollar. Defense in depth for the 08-16 shape — a bot doing 1,200+ referrals
    // in a day cannot repeat that even if GoodDollar's own face-dedup has a timing gap
    // (it is not instant — see project_gooddollar_whitelist_drop) or a different
    // verification hole turns up later. Checked against `referrals`, not `g_ledger`,
    // because the abuse is claiming referred-wallet slots, not just getting paid.
    let recent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM referrals WHERE referrer_wallet = $1 AND created_at > now() - interval '24 hours'",
    )
    .bind(&referrer)
    .fetch_one(&state.db)
    .await
    .unwrap_or(0);
    // Ambassadors work events and classrooms, where dozens sign up in a day. The
    // verified-wallet gate above still applies to every one of them.
    let is_ambassador = crate::handlers::ambassadors::is_ambassador(&state.db, &referrer).await;
    if recent >= REFERRAL_DAILY_CAP && !is_ambassador {
        tracing::warn!(
            "referral capped: {} already credited {} referrals in the last 24h (cap {}), skipping {}",
            referrer, recent, REFERRAL_DAILY_CAP, referred,
        );
        return;
    }

    // Claim the one-per-referred-wallet slot. `amount` stays 0 and `status` stays
    // 'recorded': this row is now just the leaderboard fact "X referred Y, when" —
    // any campaign live at `created_at` picks it up from here (see campaigns::current
    // and campaigns::payout), and it never triggers a payout on its own. If this
    // inserts nothing the referral was already recorded, which is what makes a
    // retried or replayed create_player safe.
    let _ = sqlx::query(
        "INSERT INTO referrals (referred_wallet, referrer_wallet, amount, status)
         VALUES ($1, $2, 0, 'recorded') ON CONFLICT (referred_wallet) DO NOTHING",
    )
    .bind(referred)
    .bind(&referrer)
    .execute(&state.db)
    .await;
}

/// Pay ONE referral from the main reward pool and record the outcome. Idempotent.
///
/// 2026-08-25: no longer called automatically. Referrals stopped paying G$ on their
/// own (see credit_referral) — this is now a MANUAL exception tool only, wired to
/// `POST /admin/referrals/retry` for the rare case an admin decides a specific
/// referral should be paid outside the normal campaign-payout path
/// (`campaigns::payout`, which pays a leaderboard, not individual rows). The 15-min
/// reconcile sweep in battles.rs no longer calls this either — it does its own
/// fraud-only cleanup directly, see `run_reconcile_sweep`.
///
/// Safe to call repeatedly on the same referral: the on-chain reference is derived from
/// the referred wallet, so `reward_ref_used` catches a payout that already landed and
/// marks the row paid rather than sending twice. Returns the status it settled on.
const REFERRAL_PAYOUT_PAUSED: bool = false;

pub async fn settle_referral(
    db: &sqlx::PgPool,
    chain: &crate::services::chain::ChainWriter,
    referrer: &str,
    referred: &str,
    amount_g: u64,
) -> &'static str {
    // Same list services::chain checks before any distribute_* call, so this wallet
    // is blocked from every reward type, not just referrals. Checked here too (rather
    // than relying solely on the chain-level block) so the row gets the specific
    // 'fraud_blocked' status instead of sitting as a generically-retried 'failed'.
    if crate::services::fraud_blocklist::is_blocked_str(referrer) {
        tracing::warn!("referral BLOCKED (confirmed fraud wallet): {} owed {} G$, permanently refusing", referrer, amount_g);
        let _ = sqlx::query("UPDATE referrals SET status = 'fraud_blocked' WHERE referrer_wallet = $1 AND referred_wallet = $2")
            .bind(referrer).bind(referred).execute(db).await;
        return "fraud_blocked";
    }
    if REFERRAL_PAYOUT_PAUSED {
        tracing::warn!("referral payout paused: {} owed {} G$ to {}, not paying", referrer, amount_g, referred);
        return "paused";
    }

    let Ok(addr) = referrer.parse::<Address>() else {
        tracing::error!("referral settle: {} is not a valid address", referrer);
        return "failed";
    };
    let reference = ethers::utils::keccak256(format!("referral:{}", referred).as_bytes());

    // Already delivered on a previous attempt whose DB write did not land.
    if chain.reward_ref_used(reference).await.unwrap_or(false) {
        let _ = sqlx::query("UPDATE referrals SET status = 'paid', paid_at = now() WHERE referred_wallet = $1")
            .bind(referred).execute(db).await;
        return "paid";
    }

    match chain.distribute_reward(addr, amount_g, reference).await {
        Ok(Some(tx)) => {
            let _ = sqlx::query(
                "UPDATE referrals SET status = 'paid', tx_hash = $1, paid_at = now()
                 WHERE referred_wallet = $2",
            )
            .bind(&tx).bind(referred).execute(db).await;
            crate::handlers::ledger::insert_ledger_entry(
                db, referrer, "referral_reward",
                rust_decimal::Decimal::from(amount_g), Some(&tx), None,
                crate::services::chain_id::ChainId::Celo,
            ).await;
            tracing::info!("referral paid: {} recruited {} (+{} G$)", referrer, referred, amount_g);
            "paid"
        }
        _ => {
            let _ = sqlx::query("UPDATE referrals SET status = 'failed' WHERE referred_wallet = $1")
                .bind(referred).execute(db).await;
            tracing::error!("referral payout FAILED for {} (recruited {})", referrer, referred);
            "failed"
        }
    }
}

pub async fn create_player(
    req: HttpRequest,
    state: web::Data<AppState>,
    body: web::Json<CreatePlayerRequest>,
) -> HttpResponse {
    // Blunt volume control, not an identity check — see check_gooddollar_whitelisted
    // in credit_referral for the real gate. This just stops one IP from scripting
    // unlimited account creation (exploited 2026-08-16, see credit_referral).
    let ip = req.connection_info().realip_remote_addr().unwrap_or("unknown").to_string();
    if !state.signup_ip_limiter.check(&format!("create_player:{}", ip)) {
        return HttpResponse::TooManyRequests()
            .json(json!({"error": "Too many signups from this address. Slow down."}));
    }

    let wallet = normalize_wallet(&body.wallet_address);
    // This upserts, so without proof of ownership anyone could rewrite an existing
    // player's name, class or login email.
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    // Real identity gate, server-side. The frontend already runs this exact
    // check before it ever calls this endpoint (OnboardingPage.tsx's `verify`
    // step), so a legitimate signup always passes it here too — this closes
    // the gap for callers that skip the browser and hit the API directly.
    // Exploited 2026-08-16 for referral farming (see credit_referral); the
    // same unauthenticated path also let a bot mint 14k+ confirmed accounts
    // and burn real relay gas on ~1,000 on-chain claim txs, neither of which
    // required a referral.
    //
    // Scoped to brand-new wallets only:
    //   - An existing wallet re-running onboarding (the "confirm your class"
    //     flow for reconstructed players) already passed this the first time
    //     its row was created; re-checking would strand real players if
    //     GoodDollar's API has a transient blip during a routine re-confirm.
    //
    // Nothing in the request can switch this off: signup used to read an
    // `edition` from the body, and a non-web value skipped the whitelist check.
    {
        let already_exists: Option<(String,)> =
            sqlx::query_as("SELECT wallet_address FROM players WHERE wallet_address = $1")
                .bind(&wallet)
                .fetch_optional(&state.db)
                .await
                .unwrap_or(None);

        if already_exists.is_none()
            && !check_gooddollar_whitelisted(&wallet).await.unwrap_or(false)
        {
            return HttpResponse::Forbidden().json(json!({
                "error": "Wallet is not GoodDollar-verified. Complete identity verification first."
            }));
        }
    }

    let customization = body.character_customization.clone()
        .unwrap_or(serde_json::Value::Object(Default::default()));

    let result = sqlx::query_as::<_, crate::models::player::Player>(
        "INSERT INTO players (
            wallet_address, username, display_name, character_class,
            character_customization, play_style, avatar, character_name,
            rank, xp, attack_stat, defense_stat, speed_stat,
            g_earned_lifetime, last_active, decay_status, wins, losses, character_confirmed,
            magic_email, magic_issuer
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Iron', 0, $9, $10, $11, 0, now(), 'none', 0, 0, true, $12, $13)
         ON CONFLICT (wallet_address) DO UPDATE
           SET character_class         = COALESCE(EXCLUDED.character_class, players.character_class),
               character_customization = CASE
                 WHEN EXCLUDED.character_customization::text = '{}' THEN players.character_customization
                 ELSE EXCLUDED.character_customization
               END,
               username     = COALESCE(EXCLUDED.username, players.username),
               display_name = COALESCE(EXCLUDED.display_name, players.display_name),
               magic_email  = COALESCE(EXCLUDED.magic_email, players.magic_email),
               magic_issuer = COALESCE(EXCLUDED.magic_issuer, players.magic_issuer),
               character_confirmed = true
         RETURNING *",
    )
    .bind(&wallet)
    .bind(&body.username)
    .bind(&body.display_name)
    .bind(&body.character_class)
    .bind(sqlx::types::Json(&customization))
    .bind(&body.play_style)
    .bind(body.avatar.as_deref().unwrap_or(""))
    .bind(&body.character_name)
    .bind(body.attack_stat.unwrap_or(10).clamp(4, 19))
    .bind(body.defense_stat.unwrap_or(10).clamp(4, 19))
    .bind(body.speed_stat.unwrap_or(10).clamp(4, 19))
    .bind(&body.magic_email)
    .bind(&body.magic_issuer)
    .fetch_one(&state.db)
    .await;

    match result {
        Ok(player) => {
            // Credit whoever recruited them. Gated on the same "brand new" signal
            // as the character claim below, so re-running onboarding for an
            // existing player cannot trigger a second referral — and the
            // one-row-per-referred-wallet key stops it even if that changed.
            if player.character_claim_tx.is_none() {
                if let Some(referrer) = body.referred_by.as_deref().filter(|r| !r.is_empty()) {
                    credit_referral(&state, &wallet, referrer).await;
                }
            }

            // Background chain write — only for brand-new players (no existing claim tx).
            // Retries a few times with backoff: the dominant failure mode observed in
            // production is the relay running dry of CELO gas, which a submit-time retry
            // a few seconds later doesn't fix if the tank is still empty. That longer
            // outage is handled by the admin `/players/character-claims/retry` endpoint
            // instead — this loop only smooths over transient RPC/nonce blips so most
            // claims don't need that manual step at all.
            if player.character_claim_tx.is_none() {
                if let Some(chain) = state.chain.as_ref().cloned() {
                    // Player-sent path: the claim is a signed record the player's own
                    // wallet sends at signup (their first transaction to Valor), so they
                    // count as a new player; the relay sends it if they don't.
                    if let (true, Ok(addr)) = (chain.signed_records_live(), wallet.parse::<Address>()) {
                        let class = player.character_class.clone().unwrap_or_default();
                        let id = ethers::utils::keccak256(format!("character:{}", wallet).as_bytes());
                        let tx = chain.sign_character(id, addr, &class, &player.character_name);
                        crate::services::outbox::issue_after(&state.db, &tx, &wallet, json!({}),
                            crate::services::outbox::PLAYER_SENDS_GRACE_SECS).await;
                        return HttpResponse::Ok().json(player);
                    }
                    let addr_str = wallet.clone();
                    let class = player.character_class.clone().unwrap_or_default();
                    let name = player.character_name.clone();
                    let db = state.db.clone();
                    tokio::spawn(async move {
                        let Ok(addr) = addr_str.parse::<Address>() else { return };
                        const DELAYS_SECS: [u64; 3] = [2, 8, 20];
                        for (attempt, delay) in DELAYS_SECS.iter().enumerate() {
                            if attempt > 0 {
                                tokio::time::sleep(std::time::Duration::from_secs(*delay)).await;
                            }
                            if let Some(hash) = chain.claim_character(addr, class.clone(), name.clone()).await {
                                let hash_str = format!("{:?}", hash);
                                let _ = sqlx::query(
                                    "UPDATE players SET character_claim_tx = $1 WHERE wallet_address = $2",
                                )
                                .bind(hash_str)
                                .bind(&addr_str)
                                .execute(&db)
                                .await;
                                return;
                            }
                        }
                        tracing::error!(
                            "claimCharacter gave up after {} attempts for {} — needs /players/character-claims/retry",
                            DELAYS_SECS.len(), addr_str
                        );
                    });
                }
            }
            HttpResponse::Ok().json(player)
        }
        Err(e) => {
            tracing::error!("Failed to create player: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Failed to create player"}))
        }
    }
}

// ── GET /players ──────────────────────────────────────────────────────────────
/// How recently a player must have played to count as ACTIVE on the War Board.
/// Matches the decay grace period, so the moment the game starts taking your rank is
/// the same moment the board stops treating you as current.
const LEADERBOARD_ACTIVE_HOURS: i64 = 72;

pub async fn list_players(state: web::Data<AppState>) -> HttpResponse {
    // Sort by position on THE ladder, not a hand-written CASE. The old CASE still
    // spelled out the original five ranks, so the two tiers added later were wrong:
    // Emerald, the second-HIGHEST rank, fell into the `ELSE` bucket and sorted below
    // Silver, tied with Bronze and Iron. Deriving the order from RANK_LADDER means a
    // future tier is ordered correctly the moment it is added there.
    //
    // prestige_level is the second key: past Diamond the rank name stops changing, so
    // without it the game's most accomplished players (Diamond II, III…) sorted level
    // with someone who had just arrived at Diamond, broken only by leftover bar XP.
    //
    // The array is built from a compile-time const of static strings, so the format!
    // carries no user input and cannot be injected into.
    // ACTIVITY IS THE FIRST KEY. The board ranks people who are playing, not people who
    // once played. A rank is a claim about how good you are right now, so someone who
    // walked away sinks beneath everyone still turning up, whatever their badge says,
    // and climbs back only by playing. Decay is the other half of the same idea: keep
    // going and the badge itself steps down (see handlers/decay.rs), so the longer the
    // absence the further they fall on BOTH keys rather than parking at the top.
    //
    // Read from last_active rather than decay_status, deliberately. decay_status only
    // changes when the cron runs, and that scheduler drifts by hours, so a stale status
    // would let someone linger at the top. last_active is always current.
    let ladder = crate::handlers::battles::RANK_LADDER
        .iter()
        .map(|r| format!("'{}'", r))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT * FROM players
         ORDER BY (last_active >= NOW() - INTERVAL '{active} hours') DESC,
                  array_position(ARRAY[{ladder}]::text[], rank) DESC NULLS LAST,
                  prestige_level DESC,
                  xp DESC,
                  last_active DESC
         LIMIT 50",
        active = LEADERBOARD_ACTIVE_HOURS,
        ladder = ladder
    );
    let result = sqlx::query_as::<_, crate::models::player::Player>(&sql)
        .fetch_all(&state.db)
        .await;

    // Each row carries the player's group so the War Board can show the badge. One
    // extra query for the 50 wallets on the board, not a join on the player struct,
    // so `Player` stays the same shape everywhere else it is used.
    let result = match result {
        Ok(players) => {
            let wallets: Vec<String> = players.iter().map(|p| p.wallet_address.clone()).collect();
            let groups: std::collections::HashMap<String, (String, String)> = sqlx::query_as::<_, (String, String, String)>(
                "SELECT m.wallet_address, g.slug, g.name
                 FROM group_members m JOIN player_groups g ON g.id = m.group_id
                 WHERE m.wallet_address = ANY($1) AND g.active",
            )
            .bind(&wallets)
            .fetch_all(&state.db).await.unwrap_or_default()
            .into_iter().map(|(w, slug, name)| (w, (slug, name))).collect();
            Ok(players.into_iter().map(|p| {
                let group = groups.get(&p.wallet_address).map(|(slug, name)| json!({"slug": slug, "name": name}));
                let mut v = serde_json::to_value(&p).unwrap_or_else(|_| json!({}));
                if let Some(obj) = v.as_object_mut() { obj.insert("group".into(), group.unwrap_or(serde_json::Value::Null)); }
                v
            }).collect::<Vec<_>>())
        }
        Err(e) => Err(e),
    };

    match result {
        Ok(players) => HttpResponse::Ok().json(players),
        Err(e) => {
            tracing::error!("Failed to fetch leaderboard: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── GET /players/:wallet/inventory ────────────────────────────────────────────
pub async fn get_inventory(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    #[derive(serde::Serialize, sqlx::FromRow)]
    struct InventoryRow {
        wallet_address: String,
        item_id: Uuid,
        equipped: bool,
        acquired_at: chrono::DateTime<Utc>,
    }

    let result = sqlx::query_as::<_, InventoryRow>(
        "SELECT wallet_address, item_id, equipped, acquired_at
         FROM inventory WHERE wallet_address = $1 ORDER BY acquired_at DESC",
    )
    .bind(&wallet)
    .fetch_all(&state.db)
    .await;

    match result {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            tracing::error!("Failed to fetch inventory: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── PATCH /players/:wallet/inventory/:item_id ─────────────────────────────────
#[derive(Deserialize)]
pub struct EquipTogglePath {
    pub wallet:  String,
    pub item_id: Uuid,
}

#[derive(Deserialize)]
pub struct EquipToggleRequest {
    pub equipped: bool,
}

pub async fn toggle_equip(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<EquipTogglePath>,
    body: web::Json<EquipToggleRequest>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.wallet);
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    let result = sqlx::query(
        "UPDATE inventory SET equipped = $1
         WHERE wallet_address = $2 AND item_id = $3",
    )
    .bind(body.equipped)
    .bind(&wallet)
    .bind(path.item_id)
    .execute(&state.db)
    .await;

    match result {
        // No row means they don't own it (or not yet — e.g. a resale still syncing
        // from chain). Say so, rather than "success" for an equip that never
        // happened: the client's one-tap Equip rolls back on a non-2xx.
        Ok(r) if r.rows_affected() == 0 => {
            HttpResponse::NotFound().json(json!({"error": "Item not in inventory"}))
        }
        Ok(_) => HttpResponse::Ok().json(json!({"success": true})),
        Err(e) => {
            tracing::error!("Failed to toggle equip: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── GET /players/:wallet/battles ──────────────────────────────────────────────
pub async fn get_battles(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());

    #[derive(serde::Serialize, sqlx::FromRow)]
    struct BattleRow {
        id:                    Uuid,
        challenger_wallet:     String,
        opponent_wallet:       String,
        // Null = a draw (an exact-HP timeout tie in a Face-Off match) — the
        // column has always allowed it, nothing wrote one until now.
        winner_wallet:         Option<String>,
        xp_awarded_challenger: i32,
        xp_awarded_opponent:   i32,
        is_bot:                bool,
        created_at:            chrono::DateTime<Utc>,
        game_record_tx:        Option<String>,
        // Carries mission context ({kind:"mission", level, won}) so the UI can show
        // "OP N · <mission> — WIN/LOSS" for campaign fights.
        rounds_data:           serde_json::Value,
        // REAL G$ this specific fight paid, 0 for most of them. The UI used to render
        // the player's current rank bonus on every won row, which invented money that
        // was never paid (ten rows × "+1.5k G$" against 9k lifetime earnings). The only
        // money a campaign op pays is the one-time first-clear bounty, so that is what
        // is joined here — matched on the op AND on the moment, because the bounty is
        // once per (wallet, level) and a REPLAY of a cleared op pays nothing. The
        // bounty row is written in the same request as the battle (~20ms later), so the
        // window is tight enough to attach it to the run that actually earned it.
        g_awarded:             i64,
        /// Which mode produced this row. The UI needs it because an ENDLESS row is not
        /// a defeat: dying is how an Endless run ENDS, and those rows are written with
        /// `counts_result = false` so they never touch the player's W/L record. Without
        /// this field the history painted them the same red LOSS as a real fight, so a
        /// player who had been earning per wave saw ten straight losses and 0 XP.
        mode:                  Option<String>,
    }

    let result = sqlx::query_as::<_, BattleRow>(
        "SELECT b.id, b.challenger_wallet, b.opponent_wallet, b.winner_wallet,
                b.xp_awarded_challenger, b.xp_awarded_opponent, b.is_bot, b.created_at,
                b.game_record_tx, b.rounds_data, b.mode,
                COALESCE(fc.amount, 0)::bigint AS g_awarded
         FROM battles b
         LEFT JOIN first_clear_bounties fc
                ON fc.wallet_address = b.challenger_wallet
               AND jsonb_typeof(b.rounds_data) = 'object'
               AND b.rounds_data->>'level' ~ '^[0-9]+$'
               AND fc.level = (b.rounds_data->>'level')::int
               AND fc.created_at BETWEEN b.created_at - interval '5 seconds'
                                     AND b.created_at + interval '5 seconds'
         WHERE b.challenger_wallet = $1 OR b.opponent_wallet = $1
         ORDER BY b.created_at DESC
         LIMIT 10",
    )
    .bind(&wallet)
    .fetch_all(&state.db)
    .await;

    match result {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            tracing::error!("Failed to fetch battles: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── GET /players/:wallet/daily-claim-status ───────────────────────────────────
pub async fn daily_claim_status(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());

    let result: Option<(chrono::DateTime<Utc>,)> = sqlx::query_as(
        "SELECT last_claimed_at FROM daily_claims WHERE wallet_address = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    match result {
        Some((last_claimed_at,)) => {
            let next_claim_at = last_claimed_at + chrono::Duration::hours(24);
            let can_claim = Utc::now() >= next_claim_at;
            HttpResponse::Ok().json(json!({
                "last_claimed_at": last_claimed_at,
                "next_claim_at": next_claim_at,
                "can_claim": can_claim,
            }))
        }
        None => HttpResponse::Ok().json(json!({ "can_claim": true })),
    }
}

// ── GET /players/search?q=:query ─────────────────────────────────────────────
#[derive(Deserialize)]
pub struct SearchQuery {
    pub q: String,
    pub exclude: Option<String>,
}

// ── GET /players/by-username/:username ────────────────────────────────────────
/// Resolve a username to its player, EXACTLY.
///
/// `search_players` exists but does a LIKE match, which is right for a search box
/// and wrong for a permalink: /Ember would resolve to EmberForge and send a
/// visitor to the wrong warrior. This is a case-insensitive equality lookup so
/// playvalor.app/<username> can only ever land on the person it names.
pub async fn get_player_by_username(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let username = path.into_inner();
    if username.len() < 3 || username.len() > 20 {
        return HttpResponse::NotFound().json(json!({"error": "No such player"}));
    }

    let result = sqlx::query_as::<_, crate::models::player::Player>(
        "SELECT * FROM players WHERE LOWER(username) = LOWER($1) LIMIT 1",
    )
    .bind(&username)
    .fetch_optional(&state.db)
    .await;

    match result {
        Ok(Some(player)) => HttpResponse::Ok().json(player),
        Ok(None) => HttpResponse::NotFound().json(json!({"error": "No such player"})),
        Err(e) => {
            tracing::error!("username lookup failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── GET /players/by-username/:username/login-email ────────────────────────────
/// Sign-in recovery: a player who forgot which email they signed up with can
/// type their username instead. This resolves it to the `magic_email` already
/// on file so the CLIENT can drive the exact same `loginWithEmailOTP` flow it
/// already has — no password, no new session model, just a lookup.
///
/// `wallet` is returned alongside the email so the caller can verify, after
/// the OTP login completes, that it actually landed on the wallet this
/// username belongs to — Magic can mint a different wallet for the same
/// email under a different login method (see MagicAuthProvider's own comment
/// on this), so that check is what stops a stale/cross-method email from
/// silently dropping the player into an unfamiliar account.
#[derive(sqlx::FromRow)]
struct LoginEmailRow {
    wallet_address: String,
    magic_email:    Option<String>,
}

pub async fn resolve_login_email(
    req:   HttpRequest,
    state: web::Data<AppState>,
    path:  web::Path<String>,
) -> HttpResponse {
    let ip = req.connection_info().realip_remote_addr().unwrap_or("unknown").to_string();
    if !state.battle_limiter.check(&format!("login_email_lookup:{}", ip)) {
        return HttpResponse::TooManyRequests().json(json!({"error": "Too many requests. Slow down."}));
    }

    let username = path.into_inner();
    if username.len() < 3 || username.len() > 20 {
        return HttpResponse::NotFound().json(json!({"error": "No such player"}));
    }

    let result: Result<Option<LoginEmailRow>, _> = sqlx::query_as(
        "SELECT wallet_address, magic_email FROM players WHERE LOWER(username) = LOWER($1) LIMIT 1",
    )
    .bind(&username)
    .fetch_optional(&state.db)
    .await;

    match result {
        Ok(Some(row)) => match row.magic_email {
            Some(email) => HttpResponse::Ok().json(json!({"email": email, "wallet": row.wallet_address})),
            None => HttpResponse::Conflict().json(json!({
                "error": "This account doesn't have an email login — connect your wallet instead",
            })),
        },
        Ok(None) => HttpResponse::NotFound().json(json!({"error": "No such player"})),
        Err(e) => {
            tracing::error!("login email lookup failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

pub async fn search_players(
    state: web::Data<AppState>,
    query: web::Query<SearchQuery>,
) -> HttpResponse {
    let q       = format!("%{}%", query.q.to_lowercase());
    let exclude = query.exclude.as_deref().unwrap_or("");

    let result = sqlx::query_as::<_, crate::models::player::Player>(
        "SELECT * FROM players
         WHERE (LOWER(character_name) LIKE $1 OR LOWER(COALESCE(username,'')) LIKE $1)
           AND wallet_address != $2
         LIMIT 5",
    )
    .bind(&q)
    .bind(exclude)
    .fetch_all(&state.db)
    .await;

    match result {
        Ok(players) => HttpResponse::Ok().json(players),
        Err(e) => {
            tracing::error!("Search failed: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Search failed"}))
        }
    }
}

// ── POST /admin/referrals/retry ───────────────────────────────────────────────
// Admin, MONEY-TOUCHING. Manual exception tool — NOT a routine reconcile anymore.
//
// 2026-08-25: referrals no longer pay G$ on signup, so there is no longer a normal
// backlog of "failed" payouts this needs to sweep — `credit_referral` records
// every referral at `status = 'recorded', amount = 0` and never attempts a
// payout, so there is nothing here for it to retry. This tool now exists purely
// for the rare admin judgment call: a specific `failed`/`pending` row from BEFORE
// this change (the old flat-rate era, or a hand-adjusted amount) that is owed
// money outside the normal campaign-payout path. Deliberately excludes
// `recorded` rows — those were never promised anything and this must never start
// paying them.
//
// Pays the amount RECORDED ON THE ROW, not any current constant — whatever a
// player was promised at the time is what they are owed.
//
// Idempotent twice over: the on-chain `ref` is checked before spending gas, and
// the row is only marked 'paid' after a confirmed tx. Safe to re-run.
#[derive(Serialize)]
struct RetriedReferral {
    referrer: String,
    referred: String,
    amount_g: i64,
    status: String,
    tx_hash: Option<String>,
    error: Option<String>,
}

pub async fn retry_referrals(req: HttpRequest, state: web::Data<AppState>) -> HttpResponse {
    if let Err(resp) = crate::handlers::admin::verify_admin_token(&req) {
        return resp;
    }
    let Some(chain) = state.chain.as_ref() else {
        return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"}));
    };

    let owed: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT referrer_wallet, referred_wallet, amount FROM referrals
         WHERE status IN ('failed', 'pending') ORDER BY created_at ASC",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let mut results: Vec<RetriedReferral> = Vec::with_capacity(owed.len());
    let (mut paid_count, mut paid_g) = (0i64, 0i64);

    for (referrer, referred, amount) in owed {
        let mut row = RetriedReferral {
            referrer: referrer.clone(),
            referred: referred.clone(),
            amount_g: amount,
            status: "failed".into(),
            tx_hash: None,
            error: None,
        };
        let outcome = settle_referral(&state.db, chain, &referrer, &referred, amount.max(0) as u64).await;
        row.status = outcome.into();
        if outcome == "paid" {
            paid_count += 1;
            paid_g += amount;
        }
        results.push(row);
    }

    HttpResponse::Ok().json(json!({
        "attempted": results.len(),
        "paid":      paid_count,
        "paid_g":    paid_g,
        "results":   results,
    }))
}

#[derive(Serialize)]
struct RetriedClaim {
    wallet: String,
    status: String,
    tx_hash: Option<String>,
    error: Option<String>,
}

/// Reconciles players whose on-chain `claimCharacter` never landed a tx hash — the
/// background write in `create_or_update_player` retries transient failures on its
/// own, but a sustained relay-gas outage needs this manual sweep once the relay is
/// funded again. Safe to re-run: only targets rows still missing `character_claim_tx`,
/// and a claim that already succeeded on-chain for that wallet is a cheap no-op revert
/// on the contract side rather than a double-spend, since claiming is idempotent per
/// wallet there.
pub async fn retry_character_claims(req: HttpRequest, state: web::Data<AppState>) -> HttpResponse {
    if let Err(resp) = crate::handlers::admin::verify_admin_token(&req) {
        return resp;
    }
    let Some(chain) = state.chain.as_ref() else {
        return HttpResponse::ServiceUnavailable().json(json!({"error": "Chain relay not available"}));
    };

    let stuck: Vec<(String, Option<String>, String)> = sqlx::query_as(
        "SELECT wallet_address, character_class, character_name FROM players
         WHERE character_confirmed = true AND character_claim_tx IS NULL
           AND NOT EXISTS (SELECT 1 FROM onchain_outbox o
                           WHERE o.kind = 'character' AND o.wallet = players.wallet_address)
         ORDER BY created_at ASC",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let mut results: Vec<RetriedClaim> = Vec::with_capacity(stuck.len());
    let mut claimed_count = 0i64;

    for (wallet, class, name) in stuck {
        let mut row = RetriedClaim { wallet: wallet.clone(), status: "failed".into(), tx_hash: None, error: None };

        let Ok(addr) = wallet.parse::<Address>() else {
            row.error = Some("unparseable wallet address".into());
            results.push(row);
            continue;
        };

        match chain.claim_character(addr, class.unwrap_or_default(), name).await {
            Some(hash) => {
                let hash_str = format!("{:?}", hash);
                let _ = sqlx::query("UPDATE players SET character_claim_tx = $1 WHERE wallet_address = $2")
                    .bind(&hash_str)
                    .bind(&wallet)
                    .execute(&state.db)
                    .await;
                tracing::info!("claimCharacter retry SUBMITTED for {} tx={}", wallet, hash_str);
                claimed_count += 1;
                row.status = "submitted".into();
                row.tx_hash = Some(hash_str);
            }
            None => {
                tracing::error!("claimCharacter retry FAILED for {}", wallet);
                row.error = Some("chain write failed — see logs".into());
            }
        }
        results.push(row);
    }

    HttpResponse::Ok().json(json!({
        "attempted": results.len(),
        "submitted": claimed_count,
        "results":   results,
    }))
}

// ── GET /players/:wallet/referrals ────────────────────────────────────────────
/// How many verified fighters this player has recruited, and what they earned.
/// Public: it is the number shown on their card, and it is a boast, not a secret.
pub async fn get_referrals(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());

    // "Recruited" is the boast — every real referral, whether or not it has ever
    // paid a cent. Referrals stopped paying on signup (2026-08-25), so gating this
    // on `status = 'paid'` would show 0 for every honest recruiter going forward;
    // fraud_blocked rows are the only ones excluded, since those were never real.
    let row: Option<(i64, Option<i64>)> = sqlx::query_as(
        "SELECT COUNT(*) FILTER (WHERE status <> 'fraud_blocked')::bigint,
                SUM(amount) FILTER (WHERE status = 'paid')::bigint
         FROM referrals WHERE referrer_wallet = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);
    let (count, direct_earned) = row.unwrap_or((0, None));

    // Money earned via a campaign leaderboard payout lives in a separate table
    // (referral_campaign_payouts), not on the `referrals` rows themselves — a
    // campaign pays the leaderboard, not any one referral. Folded in here so
    // "earned_g" stays a true lifetime total across both eras.
    let campaign_earned: Option<i64> = sqlx::query_scalar(
        "SELECT SUM(amount_g)::bigint FROM referral_campaign_payouts
         WHERE wallet_address = $1 AND status = 'paid'",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None)
    .flatten();

    HttpResponse::Ok().json(json!({
        "recruited": count,
        "earned_g": direct_earned.unwrap_or(0) + campaign_earned.unwrap_or(0),
    }))
}

// ── GET /players/:wallet/face-off-rating ───────────────────────────────────────
/// Face-Off ELO — track + display only, no effect on matchmaking or stakes.
/// See `arena_server.rs`'s `update_face_off_ratings`. Public for the same
/// reason referrals are: it's a stat the lobby shows, not a secret.
pub async fn get_face_off_rating(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    let rating: Option<i32> = sqlx::query_scalar(
        "SELECT rating FROM face_off_ratings WHERE wallet_address = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    HttpResponse::Ok().json(json!({ "rating": rating.unwrap_or(1200) }))
}

// ── GET /players/:wallet/achievements ─────────────────────────────────────────
pub async fn get_achievements(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());

    #[derive(serde::Serialize, sqlx::FromRow)]
    struct AchievementRow {
        achievement_id: uuid::Uuid,
        name:           String,
        description:    String,
        image_url:      String,
        unlocked_at:    chrono::DateTime<Utc>,
    }

    let result = sqlx::query_as::<_, AchievementRow>(
        "SELECT pa.achievement_id, a.name, a.description, a.image_url, pa.unlocked_at
         FROM player_achievements pa
         JOIN achievements a ON a.id = pa.achievement_id
         WHERE pa.wallet_address = $1
         ORDER BY pa.unlocked_at DESC
         LIMIT 6",
    )
    .bind(&wallet)
    .fetch_all(&state.db)
    .await;

    match result {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            tracing::error!("Failed to fetch achievements: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── POST /players/:wallet/achievements/check ──────────────────────────────────
pub async fn check_achievements(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    #[derive(serde::Serialize, sqlx::FromRow)]
    struct NewAchievement {
        achievement_id:   uuid::Uuid,
        achievement_name: String,
        unlocked_at:      chrono::DateTime<Utc>,
    }

    let result = sqlx::query_as::<_, NewAchievement>(
        "SELECT * FROM check_and_unlock_achievements($1)",
    )
    .bind(&wallet)
    .fetch_all(&state.db)
    .await;

    match result {
        Ok(rows) => HttpResponse::Ok().json(rows),
        Err(e) => {
            tracing::error!("Failed to check achievements: {}", e);
            HttpResponse::InternalServerError().json(json!({"error": "Database error"}))
        }
    }
}

// ── POST /players/:wallet/freeze-decay ───────────────────────────────────────
// Requires the player to own at least one shield category item.
// Consumes one shield, then freezes decay for 7 days.
pub async fn freeze_decay(
    req: HttpRequest,
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    // Find the first owned shield item
    let shield: Option<(Uuid,)> = sqlx::query_as(
        "SELECT inventory.item_id FROM inventory
         JOIN items ON inventory.item_id = items.id
         WHERE inventory.wallet_address = $1 AND items.category = 'shield'
         LIMIT 1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some((shield_item_id,)) = shield else {
        return HttpResponse::UnprocessableEntity()
            .json(json!({"error": "No Protection Shield in inventory"}));
    };

    // Consume the shield
    let _ = sqlx::query(
        "DELETE FROM inventory WHERE wallet_address = $1 AND item_id = $2",
    )
    .bind(&wallet)
    .bind(shield_item_id)
    .execute(&state.db)
    .await;

    let frozen_until = Utc::now() + chrono::Duration::days(7);

    let _ = sqlx::query(
        "UPDATE players
         SET decay_frozen_until = $1, decay_status = 'none'
         WHERE wallet_address = $2",
    )
    .bind(frozen_until)
    .bind(&wallet)
    .execute(&state.db)
    .await;

    HttpResponse::Ok().json(json!({
        "frozen_until":   frozen_until.to_rfc3339(),
        "shield_item_id": shield_item_id.to_string(),
    }))
}

// ── GET /players/{wallet}/earn-cap ─────────────────────────────────────────────
// This week's earning allowance. Public (same as the rest of the player reads) and
// cheap: three indexed sums. Exists so the UI can SHOW the cap — a player whose
// rewards quietly shrink with no explanation reports a payout bug, which costs
// more than the cap saves.
pub async fn get_earn_cap(state: web::Data<AppState>, path: web::Path<String>) -> HttpResponse {
    let wallet = normalize_wallet(&path.into_inner());
    HttpResponse::Ok().json(crate::services::earn_cap::status_for(&state.db, &wallet).await)
}
