use actix_web::{web, HttpRequest, HttpResponse};
use ethers::{
    contract::abigen,
    providers::{Http, Middleware, Provider},
    types::Address,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;

use crate::utils::normalize_wallet;
use crate::AppState;

#[derive(Serialize)]
pub struct VerifyResponse {
    verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    face_verify_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

abigen!(
    GoodDollarIdentity,
    r#"[
        function getWhitelistedRoot(address account) external view returns (address)
    ]"#
);

// GoodDollar's IdentityV2 contract on Celo mainnet. Same address the frontend's
// citizen-sdk resolves for `env: 'production'` (apps/web/src/lib/gooddollar.ts,
// via @goodsdks/citizen-sdk's chainConfigs[CELO].contracts.production.identityContract).
const CELO_IDENTITY_CONTRACT: &str = "0xC361A6E67822a0EDc17D899227dd9FC50BD62F42";

/// Whether GoodDollar has approved this wallet, on Celo or on Fuse. Either one is
/// the same face check; approvals can land on Fuse without reaching Celo, and
/// holding someone to Celo alone then locks out a person GoodDollar has passed.
///
/// `None` only when Celo could not be read and Fuse does not show an approval.
pub async fn check_gooddollar_whitelisted(wallet: &str) -> Option<bool> {
    let account: Address = wallet.parse().ok()?;
    match whitelisted_on_celo(account).await {
        Some(true) => Some(true),
        celo => {
            if whitelisted_on_fuse(account).await == Some(true) {
                Some(true)
            } else {
                celo
            }
        }
    }
}

/// Ground truth for "has GoodDollar ever verified this wallet is a unique
/// human" — read directly from their IdentityV2 contract on Celo, exactly the
/// way the frontend's own pre-check does it (checkWhitelistStatusReadOnly in
/// apps/web/src/lib/gooddollar.ts, via citizen-sdk's getWhitelistedRoot). A
/// non-zero returned "root" address means whitelisted; zero means not.
///
/// This used to call a REST endpoint (`GOOD_DOLLAR_API_URL`, defaulting to
/// `https://gooddollar-api.gooddollar.org`) that does not resolve in DNS at
/// all — every call failed, so this always returned `None`, and every caller
/// below treats `None` as "not verified" (`.unwrap_or(false)`, fail-closed by
/// design so an API outage can't be used to bypass verification). The result
/// was that POST /players rejected every brand-new signup, legitimate or not,
/// from the moment the check went live (2026-08-16) — confirmed by zero new
/// `players` rows in the 48+ hours since. Reading on-chain instead removes
/// the dependency on that dead host entirely and matches the one check that
/// was actually working (the frontend's).
async fn whitelisted_on_celo(account: Address) -> Option<bool> {
    let rpc_url = std::env::var("CELO_RPC_URL").unwrap_or_else(|_| "https://forno.celo.org".into());
    let provider = Provider::<Http>::try_from(rpc_url.as_str())
        .map_err(|e| tracing::warn!("GoodDollar identity check: bad RPC URL {}: {}", rpc_url, e))
        .ok()?;

    let contract_addr: Address = std::env::var("GOODDOLLAR_IDENTITY_CONTRACT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or_else(|| CELO_IDENTITY_CONTRACT.parse().expect("valid const address"));

    let contract = GoodDollarIdentity::new(contract_addr, Arc::new(provider));
    match contract.get_whitelisted_root(account).call().await {
        Ok(root) => Some(root != Address::zero()),
        Err(e) => {
            tracing::warn!("GoodDollar on-chain whitelist check failed for {:?}: {}", account, e);
            None
        }
    }
}

// GoodDollar's identity contract on Fuse, their home chain. Approvals can land here
// without reaching Celo.
const FUSE_IDENTITY_CONTRACT: &str = "0x2F9C28de9e6d44b71B91b8BA337A5D82e308E7BE";

async fn whitelisted_on_fuse(account: Address) -> Option<bool> {
    let rpc_url = std::env::var("FUSE_RPC_URL").unwrap_or_else(|_| "https://rpc.fuse.io".into());
    let provider = Provider::<Http>::try_from(rpc_url.as_str()).ok()?;
    let contract_addr: Address = FUSE_IDENTITY_CONTRACT.parse().expect("valid const address");
    GoodDollarIdentity::new(contract_addr, Arc::new(provider))
        .get_whitelisted_root(account)
        .call()
        .await
        .map(|root| root != Address::zero())
        .map_err(|e| tracing::warn!("GoodDollar Fuse whitelist check failed for {:?}: {}", account, e))
        .ok()
}

/// Asks GoodDollar's server to copy an approval to the chains that lack it. It is the
/// call their own wallet app makes, and it can only copy an approval that exists.
async fn request_gooddollar_sync(account: Address) -> Result<(), String> {
    let base = std::env::var("GOODSERVER_URL").unwrap_or_else(|_| "https://goodserver.gooddollar.org".into());
    let url = format!("{}/syncWhitelist/{}", base, ethers::utils::to_checksum(&account, None));
    let body: serde_json::Value = reqwest::Client::new()
        .get(url)
        .timeout(Duration::from_secs(45))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    if body["ok"] == 1 {
        Ok(())
    } else {
        Err(body["error"].as_str().map(str::to_string).unwrap_or_else(|| body.to_string()))
    }
}

// ── POST /identity/sync ──────────────────────────────────────────────────────
// Answers whether a wallet is approved, and when the approval is on Fuse only,
// has GoodDollar copy it to Celo, which their daily claim needs. No session: a
// newcomer has none, and this can only finish an approval GoodDollar already made.
pub async fn sync_identity(
    req: HttpRequest,
    state: web::Data<AppState>,
    body: web::Json<RecordVerificationRequest>,
) -> HttpResponse {
    let ip = req.connection_info().realip_remote_addr().unwrap_or("unknown").to_string();
    if !state.run_ip_limiter.check(&format!("identity_sync:{}", ip)) {
        return HttpResponse::TooManyRequests().json(json!({"error": "Too many requests. Slow down."}));
    }
    let wallet = normalize_wallet(&body.wallet_address);
    let Ok(account) = wallet.parse::<Address>() else {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    };

    let celo = whitelisted_on_celo(account).await;
    if celo == Some(true) {
        return HttpResponse::Ok().json(json!({"approved": true}));
    }
    if whitelisted_on_fuse(account).await != Some(true) {
        return HttpResponse::Ok().json(json!({"approved": false}));
    }

    // Not made to wait: they are approved already. Asked at most once in ten minutes.
    static ASKED: std::sync::OnceLock<dashmap::DashMap<String, std::time::Instant>> = std::sync::OnceLock::new();
    let asked = ASKED.get_or_init(dashmap::DashMap::new);
    let recently = asked.get(&wallet).is_some_and(|t| t.elapsed().as_secs() < 600);
    if celo == Some(false) && !recently {
        asked.insert(wallet.clone(), std::time::Instant::now());
        tokio::spawn(copy_approval_to_celo(state.db.clone(), wallet, account));
    }

    HttpResponse::Ok().json(json!({"approved": true}))
}

async fn copy_approval_to_celo(db: sqlx::PgPool, wallet: String, account: Address) {
    let started = std::time::Instant::now();
    let asked = request_gooddollar_sync(account).await;
    let mut on_celo = false;
    for attempt in 0..5 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        if whitelisted_on_celo(account).await == Some(true) {
            on_celo = true;
            break;
        }
    }

    // Kept beside the other verification reports, so a failing sync is visible.
    let outcome = format!(
        "VERIFY: approved on Fuse only, sync {}, {} after {}s",
        match &asked { Ok(()) => "accepted".to_string(), Err(e) => format!("failed ({e})") },
        if on_celo { "now on Celo" } else { "still not on Celo" },
        started.elapsed().as_secs(),
    );
    tracing::info!("{} [{}]", outcome, wallet);
    let _ = sqlx::query("INSERT INTO client_errors (wallet_address, message) VALUES ($1, $2)")
        .bind(&wallet)
        .bind(outcome.chars().take(500).collect::<String>())
        .execute(&db)
        .await;
}

/// Gate for starting any run: `Some(response)` means refuse with it, `None` means go on.
///
/// Verified humans only, checked when someone PLAYS and not just when a character is
/// created. GoodDollar un-whitelists some wallets within days of verifying, so a check
/// that only ran at onboarding would let a lapsed or duplicate wallet keep climbing a
/// board that pays real money. A definite "not whitelisted" blocks. An RPC failure lets
/// the run through (logged), because a Celo RPC hiccup must not lock every player out
/// in the middle of an event. Called once per run start, never per wave.
pub async fn refuse_if_unverified(wallet: &str) -> Option<HttpResponse> {
    // A wallet seen whitelisted in the last 10 minutes skips the RPC round trip. Only
    // positives are cached, so someone who just verified is never stuck behind a stale no.
    static OK: std::sync::OnceLock<dashmap::DashMap<String, std::time::Instant>> = std::sync::OnceLock::new();
    let ok = OK.get_or_init(dashmap::DashMap::new);
    if let Some(t) = ok.get(wallet) {
        if t.elapsed().as_secs() < 600 { return None; }
    }
    match check_gooddollar_whitelisted(wallet).await {
        Some(false) => Some(HttpResponse::Forbidden().json(json!({
            "error": "Verify with GoodDollar to play.",
            "needs_verification": true,
        }))),
        Some(true) => { ok.insert(wallet.to_string(), std::time::Instant::now()); None }
        None => {
            tracing::warn!("run start: whitelist check unavailable for {}, allowing", wallet);
            None
        }
    }
}

/// `refuse_if_unverified`, except for players who were already in the game when
/// verification became a rule for every action (`players.grandfathered`).
pub async fn refuse_unverified_newcomer(db: &sqlx::PgPool, wallet: &str) -> Option<HttpResponse> {
    let grandfathered: bool = sqlx::query_scalar("SELECT grandfathered FROM players WHERE wallet_address = $1")
        .bind(wallet)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .unwrap_or(false);
    if grandfathered { return None; }
    refuse_if_unverified(wallet).await
}

/// The same checks as the HTTP gate, for a WebSocket's first message.
pub async fn refuse_socket(db: &sqlx::PgPool, token: &str, wallet: &str) -> Result<(), &'static str> {
    crate::auth::verify_player_token_str(token, wallet)?;
    if crate::services::fraud_blocklist::is_blocked_str(wallet) {
        return Err("This wallet is blocked");
    }
    if refuse_unverified_newcomer(db, wallet).await.is_some() {
        return Err("Verify with GoodDollar to play.");
    }
    Ok(())
}

pub async fn verify_identity(
    state: web::Data<AppState>,
    path: web::Path<String>,
) -> HttpResponse {
    let wallet = path.into_inner().to_lowercase();

    // Fast path: player already has a character in our DB → already verified
    let existing: Option<(String,)> = sqlx::query_as(
        "SELECT wallet_address FROM players WHERE LOWER(wallet_address) = $1",
    )
    .bind(&wallet)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    if existing.is_some() {
        return HttpResponse::Ok().json(VerifyResponse {
            verified: true,
            face_verify_url: None,
            error: None,
        });
    }

    let whitelisted = check_gooddollar_whitelisted(&wallet).await;

    match whitelisted {
        Some(true) => HttpResponse::Ok().json(VerifyResponse {
            verified: true,
            face_verify_url: None,
            error: None,
        }),
        Some(false) => {
            // Generate face verification URL
            // In production the frontend generates this via citizen-sdk generateFVLink.
            // The backend provides it as a fallback for server-side checks.
            let fv_url = format!(
                "https://app.gooddollar.org/face-verification?account={}",
                wallet
            );
            HttpResponse::Ok().json(VerifyResponse {
                verified: false,
                face_verify_url: Some(fv_url),
                error: None,
            })
        }
        None => {
            tracing::warn!("GoodDollar whitelist check failed for {}", wallet);
            HttpResponse::Ok().json(VerifyResponse {
                verified: false,
                face_verify_url: None,
                error: Some(
                    "Could not verify with GoodDollar. Please try again or use the frontend verification flow.".into()
                ),
            })
        }
    }
}

#[derive(Deserialize)]
pub struct RecordVerificationRequest {
    pub wallet_address: String,
}

// ── POST /identity/verified ──────────────────────────────────────────────────
// Records that a wallet passed GoodDollar verification through Valor's own
// onboarding, independent of whether it ever goes on to claim a character.
// Before this, verification left no trace anywhere unless the wallet later
// created a player row — a real gap for retention/funnel analysis, since
// "verified but never claimed" is exactly the population that gap hid.
//
// The frontend calls this every time IdentityVerification.tsx sees a positive
// whitelist result — including on repeat visits from an already-verified
// wallet, since that screen re-checks on every mount. Idempotency lives here,
// not the client: ON CONFLICT DO NOTHING means only the FIRST call for a
// wallet, ever, does anything, so repeat visits are a no-op single-row read.
//
// Re-verifies server-side rather than trusting the client's claim — same rule
// as every other identity gate in this codebase (see check_gooddollar_whitelisted
// callers): the client can assert anything, the whitelist is the only signal.
pub async fn record_verification(
    req: HttpRequest,
    state: web::Data<AppState>,
    body: web::Json<RecordVerificationRequest>,
) -> HttpResponse {
    let ip = req.connection_info().realip_remote_addr().unwrap_or("unknown").to_string();
    if !state.signup_ip_limiter.check(&format!("record_verification:{}", ip)) {
        return HttpResponse::TooManyRequests().json(json!({"error": "Too many requests. Slow down."}));
    }

    let wallet = normalize_wallet(&body.wallet_address);
    let Ok(account) = wallet.parse::<Address>() else {
        return HttpResponse::BadRequest().json(json!({"error": "Invalid wallet address"}));
    };
    // Whitelisted addresses are public on-chain, so without this anyone could record
    // strangers as Valor verifications, each one a relay-paid transaction.
    if let Err(resp) = crate::auth::verify_player_token(&req, &wallet) { return resp; }

    if !check_gooddollar_whitelisted(&wallet).await.unwrap_or(false) {
        return HttpResponse::Forbidden().json(json!({"error": "Wallet is not GoodDollar-verified"}));
    }

    let claimed = sqlx::query(
        "INSERT INTO identity_verifications (wallet_address) VALUES ($1) ON CONFLICT (wallet_address) DO NOTHING",
    )
    .bind(&wallet)
    .execute(&state.db)
    .await
    .map(|r| r.rows_affected())
    .unwrap_or(0);

    // Already recorded on a previous call (or a previous device/session) —
    // nothing new happened, so nothing new gets written on-chain either.
    if claimed == 0 {
        return HttpResponse::Ok().json(json!({"recorded": true, "new": false}));
    }

    // On-chain write is best-effort and off the request path: the frontend does
    // not wait on a chain tx to advance past this screen. The DB row (already
    // committed above) is the source of truth for "did this wallet verify" —
    // the chain tx is a secondary trace, so a relay/RPC failure here never
    // costs the wallet its verified-count.
    if let Some(chain) = state.chain.as_ref().cloned() {
        let db = state.db.clone();
        tokio::spawn(async move {
            if let Some(hash) = chain.record_verification(account).await {
                let tx_hash = format!("{:?}", hash);
                let _ = sqlx::query("UPDATE identity_verifications SET chain_tx = $1 WHERE wallet_address = $2")
                    .bind(&tx_hash)
                    .bind(&wallet)
                    .execute(&db)
                    .await;
            }
        });
    }

    HttpResponse::Ok().json(json!({"recorded": true, "new": true}))
}
