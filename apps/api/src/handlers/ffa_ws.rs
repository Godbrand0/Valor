//! Free-for-all transport — `GET /ws/ffa` and the public `GET /ffa/status`.
//!
//! Same shape as coop_ws.rs: the socket's first message identifies the player
//! (session token checked, newcomers verified), and everything after it is
//! forwarded to the ffa_server actor tagged with that wallet. The actor is the
//! referee; this file only parses and forwards.

use std::time::Duration;

use actix_web::{web, HttpRequest, HttpResponse};
use actix_ws::Message;
use futures_util::StreamExt as _;
use serde::Deserialize;
use crate::AppState;
use crate::utils::{is_valid_wallet, normalize_wallet};
use crate::services::ffa_server::{HitIn, ServerMsg, StateIn};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    Join {
        wallet: String,
        #[serde(default)] token: String,
        #[serde(default)] name: String,
        #[serde(default)] gun: String,
        #[serde(default)] sidearm: String,
    },
    State(StateIn),
    Hit(HitIn),
    TakeHealth { id: u32 },
    TakeWeapon { id: u32, #[serde(default)] slot: u8 },
    UseMedkit,
    Ready,
    Leave,
}

pub async fn ffa_ws(
    req: HttpRequest,
    stream: web::Payload,
    state: web::Data<AppState>,
) -> Result<HttpResponse, actix_web::Error> {
    let (response, mut session, mut msg_stream) = actix_ws::handle(&req, stream)?;
    let server_tx = state.ffa_server.tx.clone();
    let db = state.db.clone();
    let (client_tx, mut client_rx) = tokio::sync::mpsc::unbounded_channel::<String>();

    let mut fwd_session = session.clone();
    actix_web::rt::spawn(async move {
        while let Some(msg) = client_rx.recv().await {
            if fwd_session.text(msg).await.is_err() { break; }
        }
    });

    actix_web::rt::spawn(async move {
        let mut wallet: Option<String> = None;
        let mut deliberate = false;

        while let Some(Ok(msg)) = msg_stream.next().await {
            match msg {
                Message::Text(text) => {
                    let Ok(parsed) = serde_json::from_str::<ClientMsg>(&text) else { continue };
                    let w = match (&parsed, &wallet) {
                        (ClientMsg::Join { .. }, _) => None,
                        (_, Some(w)) => Some(w.clone()),
                        (_, None) => continue, // nothing before a join
                    };
                    match parsed {
                        ClientMsg::Join { wallet: jw, token, name, gun, sidearm } => {
                            if wallet.is_some() { continue; }
                            if !is_valid_wallet(&jw) {
                                send_err(&client_tx, "Invalid wallet address");
                                continue;
                            }
                            let jw = normalize_wallet(&jw);
                            if let Err(why) = crate::handlers::identity::refuse_socket(&db, &token, &jw).await {
                                send_err(&client_tx, why);
                                continue;
                            }
                            wallet = Some(jw.clone());
                            let _ = server_tx.send(ServerMsg::Join { wallet: jw, name, gun, sidearm, tx: client_tx.clone() });
                        }
                        ClientMsg::State(s) => { let _ = server_tx.send(ServerMsg::State { wallet: w.unwrap(), s }); }
                        ClientMsg::Hit(h) => { let _ = server_tx.send(ServerMsg::Hit { wallet: w.unwrap(), h }); }
                        ClientMsg::TakeHealth { id } => { let _ = server_tx.send(ServerMsg::TakeHealth { wallet: w.unwrap(), id }); }
                        ClientMsg::TakeWeapon { id, slot } => { let _ = server_tx.send(ServerMsg::TakeWeapon { wallet: w.unwrap(), id, slot }); }
                        ClientMsg::UseMedkit => { let _ = server_tx.send(ServerMsg::UseMedkit { wallet: w.unwrap() }); }
                        ClientMsg::Ready => { let _ = server_tx.send(ServerMsg::Ready { wallet: w.unwrap() }); }
                        ClientMsg::Leave => {
                            deliberate = true;
                            let _ = server_tx.send(ServerMsg::Leave { wallet: w.unwrap(), deliberate: true });
                        }
                    }
                }
                Message::Ping(bytes) => { let _ = session.pong(&bytes).await; }
                Message::Close(reason) => {
                    let _ = session.close(reason).await;
                    break;
                }
                _ => {}
            }
        }

        if let (Some(w), false) = (wallet, deliberate) {
            let _ = server_tx.send(ServerMsg::Leave { wallet: w, deliberate: false });
        }
    });

    Ok(response)
}

/// What's on right now: the lobby card on /multiplayer polls this. Public, like
/// a leaderboard: names and kill counts only.
pub async fn status(state: web::Data<AppState>) -> HttpResponse {
    let (reply, rx) = tokio::sync::oneshot::channel();
    if state.ffa_server.tx.send(ServerMsg::Status { reply }).is_err() {
        return HttpResponse::ServiceUnavailable().finish();
    }
    match tokio::time::timeout(Duration::from_secs(2), rx).await {
        Ok(Ok(v)) => HttpResponse::Ok().json(v),
        _ => HttpResponse::ServiceUnavailable().finish(),
    }
}

fn send_err(tx: &tokio::sync::mpsc::UnboundedSender<String>, msg: &str) {
    let _ = tx.send(serde_json::json!({ "type": "error", "message": msg }).to_string());
}
