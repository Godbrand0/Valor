//! Free-for-all — a drop-in deathmatch on the open map, run by this server.
//!
//! Everyone joins solo. Rounds run back to back:
//!
//!   lobby ──(MIN_PLAYERS seated)──▶ countdown ──▶ live ──(time or KILL_TARGET)──▶ results ──▶ lobby
//!
//! A player who joins during the lobby, the countdown or the first
//! JOIN_WINDOW of a live round (and finds a free seat) plays this round; a
//! late joiner drops straight in. Anyone else is queued and seated for the
//! next round, in the order they arrived.
//!
//! Who owns what. This is the referee, unlike co-op's relay (coop_server.rs):
//!   - Each client moves its own body and reports where it is (`State`). Movement
//!     is not simulated here; positions are only clamped to the map.
//!   - Health, kills, deaths, respawns, health packs and dropped guns live HERE.
//!     A client never says "I have 100 hp", it says "I hit X in the head with the
//!     gun in my slot 0", and this server checks the claim and prices the damage
//!     from its own gun table: the shooter must be alive and actually hold that
//!     gun, the target must be alive and in range, and nobody can land hits faster
//!     than their gun fires. Line of sight is trusted to the shooter's client.
//!     Nothing is staked in this mode, so that trust is the same trade co-op makes.
//!   - Guns picked up off the floor last for this round only. A respawn, and the
//!     next round, start you with your own loadout again.
//!
//! Purely in-memory, like co-op: a round is gone when the process restarts, and
//! no payout depends on it.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use rand::Rng as _;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc::{self, UnboundedSender}, oneshot};

use super::ffa_map::{self, BOUNDS, DROP_ZONES, HEALTH_SPOTS};

// ── Tuning (MAX_PLAYERS is mirrored in the client's FFA_MAX_PLAYERS) ─────────

/// Seats in one round. The client draws this many minus one other players.
pub const MAX_PLAYERS: usize = 10;
/// How many seated players it takes before the countdown starts. `FFA_MIN_PLAYERS`
/// overrides it (1 lets a single person test the mode alone).
const DEFAULT_MIN_PLAYERS: usize = 2;
const COUNTDOWN: Duration = Duration::from_secs(30);
/// The time limit, a backstop: rounds are won by reaching KILL_TARGET, and only
/// fall back to most kills when the clock runs out first.
pub const ROUND: Duration = Duration::from_secs(15 * 60);
/// How long into a live round a newcomer may still drop in.
pub const JOIN_WINDOW: Duration = Duration::from_secs(2 * 60);
const RESULTS: Duration = Duration::from_secs(15);
const RESPAWN: Duration = Duration::from_secs(5);
/// First to this many kills wins the round. `FFA_KILL_TARGET` overrides it
/// (a small number lets you play a whole round out when testing).
pub const KILL_TARGET: u32 = 25;
/// Freshly dropped players can't be hurt for this long (or until they fire).
const SPAWN_SHIELD: Duration = Duration::from_millis(2500);
/// While a player's game is still loading (the round just started, they joined
/// late, or they reconnected) they can't be hurt. Their client says `ready` when
/// its loading screen lifts, and the normal spawn shield runs from then. This
/// caps how long a client that never says so stays untouchable.
const ENTER_GRACE: Duration = Duration::from_secs(30);
/// A seat held for someone whose connection dropped (a refresh, a tunnel).
const RECONNECT_GRACE: Duration = Duration::from_secs(20);

pub const MAX_HP: f32 = 100.0;
const HEALTH_LIVE: usize = 16;
const HEALTH_RESPAWN: Duration = Duration::from_secs(25);
const MEDKIT_HEAL: f32 = 35.0;
const MEDKIT_COOLDOWN: Duration = Duration::from_millis(1500);
/// How long a dropped gun stays on the floor.
const WEAPON_LIFETIME: Duration = Duration::from_secs(60);
const PICKUP_REACH: f32 = 3.0;

// Damage: a hit is priced from the gun's base damage, the part struck and how far
// it flew. Full damage out to the gun's range, fading to FALLOFF_FLOOR at twice it
// (the same curve the client's sim uses on enemies, with a higher floor because
// the open map makes long fights normal).
const PVP_SCALE: f32 = 1.1;
const FALLOFF_FLOOR: f32 = 0.6;
const SHOTGUN_FALLOFF_FLOOR: f32 = 0.15;
const MAX_HIT_RANGE: f32 = 130.0;
/// Hit claims a gun can bank above its fire rate (network clumping delivers a
/// burst of honest claims together).
const FIRE_BURST: f32 = 3.0;

const TICK: Duration = Duration::from_millis(50);

// ── Public handle ─────────────────────────────────────────────────────────────

#[derive(Clone)]
pub struct FfaServerHandle {
    pub tx: UnboundedSender<ServerMsg>,
}

impl FfaServerHandle {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let min = std::env::var("FFA_MIN_PLAYERS").ok()
            .and_then(|v| v.parse::<usize>().ok())
            .map(|v| v.clamp(1, MAX_PLAYERS))
            .unwrap_or(DEFAULT_MIN_PLAYERS);
        let target = std::env::var("FFA_KILL_TARGET").ok()
            .and_then(|v| v.parse::<u32>().ok())
            .map(|v| v.clamp(1, 200))
            .unwrap_or(KILL_TARGET);
        let mut server = FfaServer::new(min);
        server.kill_target = target;
        tokio::spawn(server.run(rx));
        let tick_tx = tx.clone();
        tokio::spawn(async move {
            let mut every = tokio::time::interval(TICK);
            every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                every.tick().await;
                if tick_tx.send(ServerMsg::Tick).is_err() { break; }
            }
        });
        Self { tx }
    }
}

/// Where a client says it is and what it's doing, ~20 times a second.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct StateIn {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    #[serde(default)] pub dx: f32,
    #[serde(default)] pub dy: f32,
    #[serde(default = "minus_one")] pub dz: f32,
    #[serde(default)] pub crouch: f32,
    #[serde(default)] pub feet: f32,
    #[serde(default)] pub firing: bool,
    #[serde(default)] pub slot: u8,
}
fn minus_one() -> f32 { -1.0 }

/// "I hit this player": who, where on the body, and with which of my guns.
#[derive(Debug, Clone, Deserialize)]
pub struct HitIn {
    pub target: String,
    pub part: String,
    #[serde(default = "one")] pub pellets: u8,
    #[serde(default)] pub slot: u8,
}
fn one() -> u8 { 1 }

pub enum ServerMsg {
    Join { wallet: String, name: String, gun: String, sidearm: String, tx: UnboundedSender<String> },
    State { wallet: String, s: StateIn },
    Hit { wallet: String, h: HitIn },
    TakeHealth { wallet: String, id: u32 },
    TakeWeapon { wallet: String, id: u32, slot: u8 },
    UseMedkit { wallet: String },
    /// The client's loading screen has lifted: it can see and be seen.
    Ready { wallet: String },
    /// `deliberate`: they pressed Leave (vs. their socket dropping).
    Leave { wallet: String, deliberate: bool },
    Tick,
    /// The public lobby card: what's on, how full, can I get in.
    Status { reply: oneshot::Sender<Value> },
}

// ── State ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Lobby,
    Countdown { ends: Instant },
    Live { started: Instant, ends: Instant },
    Results { ends: Instant },
}

struct Player {
    name: String,
    tx: UnboundedSender<String>,
    /// Arrival order — who gets seated first when a round fills up.
    order: u64,
    /// Plays the current round (or the next one, before it starts). False = queued.
    seated: bool,
    connected: bool,
    gone_at: Option<Instant>,
    own: [String; 2],
    guns: [String; 2],
    hp: f32,
    alive: bool,
    /// Has been dropped into this round at least once.
    deployed: bool,
    respawn_at: Option<Instant>,
    spawned_at: Instant,
    shield: bool,
    /// Still loading in (see ENTER_GRACE): untouchable until this, or until ready.
    entering_until: Option<Instant>,
    spawn_seq: u32,
    spawn: (f32, f32),
    zone: &'static str,
    st: StateIn,
    kills: u32,
    deaths: u32,
    /// Spectator stats for this round: kills that were headshots, kills since
    /// the last death, the longest such run, and health taken off others.
    headshots: u32,
    streak: u32,
    best_streak: u32,
    damage: f32,
    medkits: u32,
    medkit_ready: Instant,
    /// Hit claims this player may still land (a token bucket refilled by the
    /// fire rate of the gun in hand).
    ammo: f32,
    ammo_at: Instant,
}

struct HealthPack { id: u32, spot: usize }
struct WeaponDrop { id: u32, gun: String, x: f32, y: f32, z: f32, until: Instant }

pub struct FfaServer {
    players: HashMap<String, Player>,
    phase: Phase,
    round_id: u32,
    min_players: usize,
    kill_target: u32,
    next_order: u64,
    next_id: u32,
    health: Vec<HealthPack>,
    /// When each taken health pack comes back (somewhere else).
    health_due: Vec<Instant>,
    weapons: Vec<WeaponDrop>,
    /// The last round's final standings, shown on the lobby card until the next ends.
    last_results: Option<Value>,
    /// The latest kills of the live round, newest last, for spectators.
    feed: VecDeque<(Instant, Value)>,
}

/// How many kills the spectator feed keeps.
const FEED_LEN: usize = 12;

impl FfaServer {
    pub fn new(min_players: usize) -> Self {
        Self {
            players: HashMap::new(),
            phase: Phase::Lobby,
            round_id: 0,
            min_players,
            kill_target: KILL_TARGET,
            next_order: 0,
            next_id: 1,
            health: Vec::new(),
            health_due: Vec::new(),
            weapons: Vec::new(),
            last_results: None,
            feed: VecDeque::new(),
        }
    }

    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<ServerMsg>) {
        while let Some(msg) = rx.recv().await {
            self.handle(msg, Instant::now());
        }
    }

    pub fn handle(&mut self, msg: ServerMsg, now: Instant) {
        match msg {
            ServerMsg::Join { wallet, name, gun, sidearm, tx } => self.on_join(wallet, name, gun, sidearm, tx, now),
            ServerMsg::State { wallet, s } => self.on_state(&wallet, s),
            ServerMsg::Hit { wallet, h } => self.on_hit(&wallet, h, now),
            ServerMsg::TakeHealth { wallet, id } => self.on_take_health(&wallet, id, now),
            ServerMsg::TakeWeapon { wallet, id, slot } => self.on_take_weapon(&wallet, id, slot, now),
            ServerMsg::UseMedkit { wallet } => self.on_use_medkit(&wallet, now),
            ServerMsg::Ready { wallet } => self.on_ready(&wallet, now),
            ServerMsg::Leave { wallet, deliberate } => self.on_leave(&wallet, deliberate, now),
            ServerMsg::Tick => self.on_tick(now),
            ServerMsg::Status { reply } => { let _ = reply.send(self.status(now)); }
        }
    }

    fn seated_count(&self) -> usize {
        self.players.values().filter(|p| p.seated).count()
    }

    fn next_id(&mut self) -> u32 {
        self.next_id = self.next_id.wrapping_add(1).max(1);
        self.next_id
    }

    // ── Joining and leaving ────────────────────────────────────────────────────

    fn on_join(&mut self, wallet: String, name: String, gun: String, sidearm: String, tx: UnboundedSender<String>, now: Instant) {
        let name: String = name.trim().chars().filter(|c| !c.is_control()).take(20).collect();
        let name = if name.is_empty() { "Operator".to_string() } else { name };
        let primary = if ffa_map::gun(&gun).is_some() { gun } else { "assault_rifle".to_string() };
        let side = if ffa_map::gun(&sidearm).is_some() { sidearm } else { "sidearm".to_string() };

        // Back again (a refresh, a second tab, a dropped connection): same seat,
        // same score, new socket.
        if let Some(p) = self.players.get_mut(&wallet) {
            p.tx = tx;
            p.connected = true;
            p.gone_at = None;
            p.name = name;
            if !p.deployed || !p.alive { p.own = [primary, side]; }
            let (seated, deployed) = (p.seated, p.deployed);
            self.welcome(&wallet, now);
            if seated && matches!(self.phase, Phase::Live { .. }) {
                if deployed {
                    // A fresh page: its game loads again before it can see.
                    if let Some(p) = self.players.get_mut(&wallet) { p.entering_until = Some(now + ENTER_GRACE); }
                    let p = &self.players[&wallet];
                    send(&p.tx, self.spawn_msg(p));
                } else {
                    self.spawn_player(&wallet, now);
                }
            }
            self.broadcast_roster();
            return;
        }

        let seat_free = self.seated_count() < MAX_PLAYERS;
        let seated = match self.phase {
            Phase::Lobby | Phase::Countdown { .. } => seat_free,
            Phase::Live { started, .. } => seat_free && now < started + JOIN_WINDOW,
            Phase::Results { .. } => false,
        };
        self.next_order += 1;
        let own = [primary, side];
        self.players.insert(wallet.clone(), Player {
            name, tx, order: self.next_order, seated, connected: true, gone_at: None,
            guns: own.clone(), own,
            hp: MAX_HP, alive: false, deployed: false, respawn_at: None, spawned_at: now, shield: false, entering_until: None,
            spawn_seq: 0, spawn: (0.0, 0.0), zone: "",
            st: StateIn::default(),
            kills: 0, deaths: 0, headshots: 0, streak: 0, best_streak: 0, damage: 0.0, medkits: 0, medkit_ready: now,
            ammo: FIRE_BURST, ammo_at: now,
        });
        tracing::info!("ffa: {} joined ({})", wallet, if seated { "seated" } else { "queued" });
        self.welcome(&wallet, now);
        if seated && matches!(self.phase, Phase::Live { .. }) {
            self.spawn_player(&wallet, now);
        }
        self.broadcast_roster();
    }

    fn on_leave(&mut self, wallet: &str, deliberate: bool, now: Instant) {
        if deliberate {
            self.remove_player(wallet);
            return;
        }
        // A dropped socket during a live round holds the seat a moment, so a
        // refresh lands back in the same game with the same score.
        let live = matches!(self.phase, Phase::Live { .. });
        match self.players.get_mut(wallet) {
            Some(p) if live && p.seated => {
                p.connected = false;
                p.gone_at = Some(now);
                self.broadcast_roster();
            }
            Some(_) => self.remove_player(wallet),
            None => {}
        }
    }

    fn remove_player(&mut self, wallet: &str) {
        if let Some(p) = self.players.remove(wallet) {
            tracing::info!("ffa: {} left", wallet);
            // Their primary falls where they stood, like a death does.
            if p.alive && matches!(self.phase, Phase::Live { .. }) {
                let now = Instant::now();
                self.drop_gun(p.guns[0].clone(), p.st.x, p.st.feet, p.st.z, now);
            }
            self.broadcast_roster();
        }
    }

    // ── The clock ──────────────────────────────────────────────────────────────

    fn on_tick(&mut self, now: Instant) {
        // Seats held for dropped connections run out.
        let expired: Vec<String> = self.players.iter()
            .filter(|(_, p)| p.gone_at.is_some_and(|t| now >= t + RECONNECT_GRACE))
            .map(|(w, _)| w.clone()).collect();
        for w in expired { self.remove_player(&w); }

        match self.phase {
            Phase::Lobby => {
                if self.seated_count() >= self.min_players {
                    self.phase = Phase::Countdown { ends: now + COUNTDOWN };
                    self.broadcast_phase(now);
                }
            }
            Phase::Countdown { ends } => {
                if self.seated_count() < self.min_players {
                    self.phase = Phase::Lobby;
                    self.broadcast_phase(now);
                } else if now >= ends {
                    self.start_round(now);
                }
            }
            Phase::Live { ends, .. } => {
                if now >= ends || !self.players.values().any(|p| p.seated && p.connected) {
                    self.end_round(now, "time");
                    return;
                }
                let due: Vec<String> = self.players.iter()
                    .filter(|(_, p)| p.seated && p.connected && p.respawn_at.is_some_and(|t| now >= t))
                    .map(|(w, _)| w.clone()).collect();
                for w in due { self.spawn_player(&w, now); }
                self.weapons.retain(|d| now < d.until);
                let ready = self.health_due.iter().filter(|t| now >= **t).count();
                self.health_due.retain(|t| now < *t);
                for _ in 0..ready { self.lay_health_pack(); }
                self.broadcast_world(now);
            }
            Phase::Results { ends } => {
                if now >= ends { self.reset_lobby(now); }
            }
        }
    }

    fn start_round(&mut self, now: Instant) {
        self.round_id += 1;
        self.phase = Phase::Live { started: now, ends: now + ROUND };
        self.feed.clear();
        self.weapons.clear();
        self.health.clear();
        self.health_due.clear();
        for _ in 0..HEALTH_LIVE.min(HEALTH_SPOTS.len()) { self.lay_health_pack(); }
        tracing::info!("ffa: round {} live with {} players", self.round_id, self.seated_count());
        self.broadcast_phase(now);
        let seated: Vec<String> = self.players.iter().filter(|(_, p)| p.seated).map(|(w, _)| w.clone()).collect();
        for w in seated {
            if let Some(p) = self.players.get_mut(&w) {
                p.kills = 0; p.deaths = 0; p.deployed = false;
                p.headshots = 0; p.streak = 0; p.best_streak = 0; p.damage = 0.0;
            }
            self.spawn_player(&w, now);
        }
    }

    /// `by` is "kills" (someone reached KILL_TARGET) or "time" (the clock ran
    /// out: most kills wins, fewer deaths breaking a tie; nobody wins on 0 kills).
    fn end_round(&mut self, now: Instant, by: &str) {
        let results = self.standings();
        let winner = results.first().filter(|w| w["kills"].as_u64().unwrap_or(0) > 0).cloned();
        tracing::info!("ffa: round {} over by {}", self.round_id, by);
        self.last_results = Some(json!({ "round": self.round_id, "standings": results, "winner": winner, "by": by }));
        self.phase = Phase::Results { ends: now + RESULTS };
        self.weapons.clear();
        self.health.clear();
        self.health_due.clear();
        let msg = json!({
            "type": "results", "round": self.round_id,
            "standings": self.last_results.as_ref().map(|r| r["standings"].clone()),
            "winner": winner, "by": by, "next_in": RESULTS.as_secs(),
        }).to_string();
        for p in self.players.values() { send(&p.tx, msg.clone()); }
        self.broadcast_phase(now);
    }

    /// Between rounds: everyone still here goes back in the lobby, seated first
    /// come first served (last round's players keep their place in that order).
    fn reset_lobby(&mut self, now: Instant) {
        let mut order: Vec<(u64, String)> = self.players.iter().map(|(w, p)| (p.order, w.clone())).collect();
        order.sort();
        for (i, (_, w)) in order.iter().enumerate() {
            if let Some(p) = self.players.get_mut(w) {
                p.seated = i < MAX_PLAYERS;
                p.alive = false;
                p.deployed = false;
                p.respawn_at = None;
                p.hp = MAX_HP;
                p.medkits = 0;
                p.guns = p.own.clone();
            }
        }
        self.phase = Phase::Lobby;
        self.broadcast_phase(now);
        self.broadcast_roster();
        // The countdown starts on the next tick if there are enough people.
    }

    // ── Dropping in ─────────────────────────────────────────────────────────────

    /// Somewhere to land. A random zone (so people cluster by chance: two, five, or
    /// one alone), avoiding a point someone living is standing near when it can.
    fn pick_drop(&self, wallet: &str) -> (&'static str, (f32, f32)) {
        let mut rng = rand::rng();
        let others: Vec<(f32, f32)> = self.players.iter()
            .filter(|(w, p)| w.as_str() != wallet && p.alive)
            .map(|(_, p)| (p.st.x, p.st.z)).collect();
        let mut best: Option<(&'static str, (f32, f32), f32)> = None;
        for _ in 0..8 {
            let (zone, pts) = DROP_ZONES[rng.random_range(0..DROP_ZONES.len())];
            let pt = pts[rng.random_range(0..pts.len())];
            let near = others.iter().map(|o| ((o.0 - pt.0).powi(2) + (o.1 - pt.1).powi(2)).sqrt())
                .fold(f32::INFINITY, f32::min);
            if near > 12.0 { return (zone, pt); }
            if best.is_none_or(|b| near > b.2) { best = Some((zone, pt, near)); }
        }
        let b = best.expect("at least one candidate");
        (b.0, b.1)
    }

    fn spawn_player(&mut self, wallet: &str, now: Instant) {
        let (zone, pt) = self.pick_drop(wallet);
        let Some(p) = self.players.get_mut(wallet) else { return };
        p.hp = MAX_HP;
        p.alive = true;
        // The first drop of a round mounts the game on their side: it loads first.
        if !p.deployed { p.entering_until = Some(now + ENTER_GRACE); }
        p.deployed = true;
        p.respawn_at = None;
        p.spawned_at = now;
        p.shield = true;
        p.spawn_seq += 1;
        p.spawn = pt;
        p.zone = zone;
        p.guns = p.own.clone();
        p.medkits = 0;
        p.st = StateIn { x: pt.0, y: 1.6, z: pt.1, dz: -1.0, ..StateIn::default() };
        p.ammo = FIRE_BURST;
        p.ammo_at = now;
        let p = &self.players[wallet];
        send(&p.tx, self.spawn_msg(p));
    }

    fn spawn_msg(&self, p: &Player) -> String {
        json!({
            "type": "spawn", "seq": p.spawn_seq, "x": r2(p.spawn.0), "z": r2(p.spawn.1), "zone": p.zone,
            "guns": p.guns, "hp": p.hp,
        }).to_string()
    }

    fn lay_health_pack(&mut self) {
        let taken: Vec<usize> = self.health.iter().map(|h| h.spot).collect();
        let free: Vec<usize> = (0..HEALTH_SPOTS.len()).filter(|i| !taken.contains(i)).collect();
        if free.is_empty() { return; }
        let spot = free[rand::rng().random_range(0..free.len())];
        let id = self.next_id();
        self.health.push(HealthPack { id, spot });
    }

    fn drop_gun(&mut self, gun: String, x: f32, y: f32, z: f32, now: Instant) {
        let id = self.next_id();
        self.weapons.push(WeaponDrop { id, gun, x, y: y.max(0.0), z, until: now + WEAPON_LIFETIME });
    }

    // ── In-round messages ──────────────────────────────────────────────────────

    fn on_state(&mut self, wallet: &str, s: StateIn) {
        let Some(p) = self.players.get_mut(wallet) else { return };
        if !p.alive { return; } // a body stays where it fell
        let ok = [s.x, s.y, s.z, s.dx, s.dy, s.dz, s.crouch, s.feet].iter().all(|v| v.is_finite());
        if !ok { return; }
        let (minx, maxx, minz, maxz) = BOUNDS;
        p.st = StateIn {
            x: s.x.clamp(minx - 2.0, maxx + 2.0),
            y: s.y.clamp(-2.0, 30.0),
            z: s.z.clamp(minz - 2.0, maxz + 2.0),
            crouch: s.crouch.clamp(0.0, 1.0),
            feet: s.feet.clamp(0.0, 30.0),
            slot: s.slot.min(1),
            ..s
        };
        // Pulling the trigger gives up your spawn shield.
        if s.firing { p.shield = false; p.entering_until = None; }
    }

    fn on_hit(&mut self, wallet: &str, h: HitIn, now: Instant) {
        if !matches!(self.phase, Phase::Live { .. }) || h.target == wallet { return; }
        let (sx, sy, sz, gun_id) = {
            let Some(s) = self.players.get_mut(wallet) else { return };
            if !s.alive || !s.seated { return; }
            let gun_id = s.guns[h.slot.min(1) as usize].clone();
            let Some(g) = ffa_map::gun(&gun_id) else { return };
            // Refill the claim bucket at this gun's rate of fire.
            let dt = now.saturating_duration_since(s.ammo_at).as_secs_f32();
            s.ammo = (s.ammo + dt * g.rpm / 60.0).min(FIRE_BURST);
            s.ammo_at = now;
            if s.ammo < 1.0 { return; }
            s.ammo -= 1.0;
            s.shield = false;
            s.entering_until = None;
            (s.st.x, s.st.y, s.st.z, gun_id)
        };
        let g = ffa_map::gun(&gun_id).expect("checked above");

        let Some(t) = self.players.get_mut(&h.target) else { return };
        if !t.alive || !t.seated { return; }
        if t.shield && now < t.spawned_at + SPAWN_SHIELD { return; }
        if t.entering_until.is_some_and(|u| now < u) { return; }
        let dist = ((t.st.x - sx).powi(2) + (t.st.y - sy).powi(2) + (t.st.z - sz).powi(2)).sqrt();
        if dist > MAX_HIT_RANGE { return; }

        let part_mult = match h.part.as_str() { "head" => 2.0, "torso" => 1.0, "arm" => 0.75, "leg" => 0.75, _ => 1.0 };
        let near = g.range;
        let far = g.range * 2.0;
        let floor = if g.pellets > 1 { SHOTGUN_FALLOFF_FLOOR } else { FALLOFF_FLOOR };
        let falloff = if dist <= near { 1.0 } else {
            let k = ((dist - near) / (far - near).max(0.001)).clamp(0.0, 1.0);
            1.0 + (floor - 1.0) * k
        };
        let pellets = h.pellets.clamp(1, g.pellets) as f32;
        let dmg = (g.damage * PVP_SCALE * part_mult * falloff * pellets).round().max(1.0);
        let dealt = dmg.min(t.hp);
        t.hp = (t.hp - dmg).max(0.0);
        let killed = t.hp <= 0.0;
        let head = h.part == "head";
        send(&t.tx, json!({
            "type": "hurt", "by": wallet, "from": [r2(sx), r2(sz)], "dmg": dmg, "part": h.part, "hp": t.hp,
        }).to_string());
        if let Some(s) = self.players.get_mut(wallet) {
            s.damage += dealt;
            send(&s.tx, json!({ "type": "hit_ok", "target": h.target, "dmg": dmg, "killed": killed, "head": head }).to_string());
        }
        if killed { self.kill(wallet, &h.target, &gun_id, head, now); }
    }

    fn kill(&mut self, killer: &str, victim: &str, gun: &str, head: bool, now: Instant) {
        let (vx, vy, vz, dropped, vname) = {
            let Some(v) = self.players.get_mut(victim) else { return };
            v.alive = false;
            v.deaths += 1;
            v.streak = 0;
            v.respawn_at = Some(now + RESPAWN);
            v.medkits = 0;
            (v.st.x, v.st.feet, v.st.z, v.guns[0].clone(), v.name.clone())
        };
        // The victim's primary lands where they fell, for anyone to take.
        self.drop_gun(dropped, vx, vy, vz, now);
        let (kname, kills) = match self.players.get_mut(killer) {
            Some(k) => {
                k.kills += 1;
                k.streak += 1;
                k.best_streak = k.best_streak.max(k.streak);
                if head { k.headshots += 1; }
                (k.name.clone(), k.kills)
            }
            None => ("?".to_string(), 0),
        };
        let msg = json!({
            "type": "kill", "killer": killer, "victim": victim, "killer_name": kname, "victim_name": vname,
            "gun": gun, "head": head, "respawn_in": RESPAWN.as_secs(),
        }).to_string();
        for p in self.players.values().filter(|p| p.seated) { send(&p.tx, msg.clone()); }
        self.feed.push_back((now, json!({ "killer": kname, "victim": vname, "gun": gun, "head": head })));
        while self.feed.len() > FEED_LEN { self.feed.pop_front(); }
        if kills >= self.kill_target { self.end_round(now, "kills"); }
    }

    fn on_take_health(&mut self, wallet: &str, id: u32, _now: Instant) {
        if !matches!(self.phase, Phase::Live { .. }) { return; }
        let Some(i) = self.health.iter().position(|h| h.id == id) else { return };
        let (hx, hz) = HEALTH_SPOTS[self.health[i].spot];
        let Some(p) = self.players.get_mut(wallet) else { return };
        if !p.alive { return; }
        if ((p.st.x - hx).powi(2) + (p.st.z - hz).powi(2)).sqrt() > PICKUP_REACH { return; }
        // No cap: carry as many as you can find.
        p.medkits += 1;
        send(&p.tx, json!({ "type": "took_health", "medkits": p.medkits }).to_string());
        self.health.remove(i);
        self.health_due.push(_now + HEALTH_RESPAWN);
    }

    /// Loaded in: the spawn shield starts now, so nobody gets a free shot at a
    /// player who was still looking at a loading screen.
    fn on_ready(&mut self, wallet: &str, now: Instant) {
        let Some(p) = self.players.get_mut(wallet) else { return };
        if p.entering_until.take().is_some_and(|u| now < u) && p.alive {
            p.spawned_at = now;
            p.shield = true;
        }
    }

    fn on_use_medkit(&mut self, wallet: &str, now: Instant) {
        if !matches!(self.phase, Phase::Live { .. }) { return; }
        let Some(p) = self.players.get_mut(wallet) else { return };
        if !p.alive || p.medkits == 0 || p.hp >= MAX_HP || now < p.medkit_ready { return; }
        p.medkits -= 1;
        p.hp = (p.hp + MEDKIT_HEAL).min(MAX_HP);
        p.medkit_ready = now + MEDKIT_COOLDOWN;
        send(&p.tx, json!({ "type": "healed", "hp": p.hp, "medkits": p.medkits }).to_string());
    }

    fn on_take_weapon(&mut self, wallet: &str, id: u32, slot: u8, now: Instant) {
        if !matches!(self.phase, Phase::Live { .. }) { return; }
        let Some(i) = self.weapons.iter().position(|d| d.id == id) else { return };
        let slot = slot.min(1) as usize;
        let (px, pfeet, pz, old) = {
            let Some(p) = self.players.get(wallet) else { return };
            let d = &self.weapons[i];
            if !p.alive { return; }
            let reach = ((p.st.x - d.x).powi(2) + (p.st.z - d.z).powi(2)).sqrt();
            if reach > PICKUP_REACH || (p.st.feet - d.y).abs() > 2.5 { return; }
            (p.st.x, p.st.feet, p.st.z, p.guns[slot].clone())
        };
        let drop = self.weapons.remove(i);
        let gun = drop.gun.clone();
        if let Some(p) = self.players.get_mut(wallet) {
            p.guns[slot] = gun.clone();
            send(&p.tx, json!({ "type": "took_weapon", "slot": slot, "gun": gun, "guns": p.guns }).to_string());
        }
        // What was in your hands goes on the floor in its place.
        if old != gun { self.drop_gun(old, px, pfeet, pz, now); }
    }

    // ── Outgoing ───────────────────────────────────────────────────────────────

    fn phase_json(&self, now: Instant) -> Value {
        let secs = |t: Instant| t.saturating_duration_since(now).as_secs_f32();
        match self.phase {
            Phase::Lobby => json!({ "phase": "lobby" }),
            Phase::Countdown { ends } => json!({ "phase": "countdown", "starts_in": secs(ends) }),
            Phase::Live { started, ends } => json!({
                "phase": "live", "ends_in": secs(ends), "join_closes_in": secs(started + JOIN_WINDOW),
            }),
            Phase::Results { ends } => json!({ "phase": "results", "next_in": secs(ends) }),
        }
    }

    fn welcome(&self, wallet: &str, now: Instant) {
        let Some(p) = self.players.get(wallet) else { return };
        let mut v = json!({
            "type": "welcome", "you": wallet, "seated": p.seated, "round": self.round_id,
            "max": MAX_PLAYERS, "min": self.min_players, "kill_target": self.kill_target,
            "round_secs": ROUND.as_secs(), "guns": p.guns,
        });
        merge(&mut v, self.phase_json(now));
        send(&p.tx, v.to_string());
    }

    fn broadcast_phase(&self, now: Instant) {
        let mut base = json!({ "type": "phase", "round": self.round_id });
        merge(&mut base, self.phase_json(now));
        for p in self.players.values() {
            let mut v = base.clone();
            v["seated"] = json!(p.seated);
            send(&p.tx, v.to_string());
        }
    }

    fn broadcast_roster(&self) {
        let mut list: Vec<(&String, &Player)> = self.players.iter().collect();
        list.sort_by_key(|(_, p)| p.order);
        let roster: Vec<Value> = list.iter().map(|(w, p)| json!({
            "id": w, "name": p.name, "seated": p.seated, "connected": p.connected,
        })).collect();
        let msg = json!({ "type": "roster", "players": roster, "max": MAX_PLAYERS }).to_string();
        for p in self.players.values() { send(&p.tx, msg.clone()); }
    }

    fn standings(&self) -> Vec<Value> {
        let mut list: Vec<(&String, &Player)> = self.players.iter().filter(|(_, p)| p.seated && p.deployed).collect();
        list.sort_by(|a, b| b.1.kills.cmp(&a.1.kills).then(a.1.deaths.cmp(&b.1.deaths)).then(a.1.order.cmp(&b.1.order)));
        list.iter().map(|(w, p)| json!({
            "id": w, "name": p.name, "kills": p.kills, "deaths": p.deaths,
            "headshots": p.headshots, "best_streak": p.best_streak, "damage": p.damage.round() as u32,
        })).collect()
    }

    /// Everyone's body, the pickups, and each recipient's own numbers.
    fn broadcast_world(&self, now: Instant) {
        let Phase::Live { ends, .. } = self.phase else { return };
        let bodies: Vec<Value> = self.players.iter()
            .filter(|(_, p)| p.seated && p.connected && p.deployed)
            .map(|(w, p)| json!({
                "id": w, "x": r2(p.st.x), "y": r2(p.st.y), "z": r2(p.st.z),
                "dx": r2(p.st.dx), "dy": r2(p.st.dy), "dz": r2(p.st.dz),
                "c": r2(p.st.crouch), "f": r2(p.st.feet), "fi": p.st.firing && p.alive,
                "g": p.guns[p.st.slot.min(1) as usize], "al": p.alive, "hp": p.hp,
                "k": p.kills, "d": p.deaths,
            })).collect();
        let health: Vec<Value> = self.health.iter().map(|h| {
            let (x, z) = HEALTH_SPOTS[h.spot];
            json!({ "id": h.id, "x": x, "z": z })
        }).collect();
        let weapons: Vec<Value> = self.weapons.iter().map(|d| json!({
            "id": d.id, "g": d.gun, "x": r2(d.x), "y": r2(d.y), "z": r2(d.z),
        })).collect();
        let left = ends.saturating_duration_since(now).as_secs_f32();
        for p in self.players.values().filter(|p| p.seated && p.connected) {
            let me = json!({
                "hp": p.hp, "al": p.alive, "med": p.medkits, "guns": p.guns, "seq": p.spawn_seq,
                "k": p.kills, "d": p.deaths,
                "respawn_in": p.respawn_at.map(|t| r2(t.saturating_duration_since(now).as_secs_f32())),
                "shield": (p.shield && now < p.spawned_at + SPAWN_SHIELD) || p.entering_until.is_some_and(|u| now < u),
            });
            send(&p.tx, json!({
                "type": "world", "left": r2(left), "players": bodies, "health": health, "weapons": weapons, "me": me,
            }).to_string());
        }
    }

    /// The public lobby card (`GET /ffa/status`).
    pub fn status(&self, now: Instant) -> Value {
        let seated = self.seated_count();
        let queued = self.players.len() - seated;
        let joinable_now = seated < MAX_PLAYERS && match self.phase {
            Phase::Lobby | Phase::Countdown { .. } => true,
            Phase::Live { started, .. } => now < started + JOIN_WINDOW,
            Phase::Results { .. } => false,
        };
        let mut leaders = self.standings();
        leaders.truncate(5);
        let players: Vec<Value> = {
            let mut l: Vec<&Player> = self.players.values().filter(|p| p.seated).collect();
            l.sort_by_key(|p| p.order);
            l.iter().map(|p| json!({ "name": p.name, "kills": p.kills })).collect()
        };
        // The spectator board: everyone in the round, best first, with what
        // they're doing right now. Before the round starts it's the seated
        // roster at zero.
        let live = matches!(self.phase, Phase::Live { .. });
        let table: Vec<Value> = {
            let mut l: Vec<(&String, &Player)> = self.players.iter()
                .filter(|(_, p)| p.seated && (p.deployed || !live)).collect();
            l.sort_by(|a, b| b.1.kills.cmp(&a.1.kills).then(a.1.deaths.cmp(&b.1.deaths)).then(a.1.order.cmp(&b.1.order)));
            l.iter().map(|(w, p)| json!({
                "id": w, "name": p.name, "kills": p.kills, "deaths": p.deaths,
                "headshots": p.headshots, "streak": p.streak, "best_streak": p.best_streak,
                "damage": p.damage.round() as u32,
                "alive": live && p.alive, "connected": p.connected,
                "gun": p.guns.get(p.st.slot as usize).unwrap_or(&p.guns[0]),
                "zone": if live { p.zone } else { "" },
                "respawn_in": p.respawn_at.filter(|_| live && !p.alive).map(|t| r2(t.saturating_duration_since(now).as_secs_f32())),
            })).collect()
        };
        let feed: Vec<Value> = self.feed.iter().rev().map(|(at, k)| {
            let mut k = k.clone();
            merge(&mut k, json!({ "ago": now.saturating_duration_since(*at).as_secs() }));
            k
        }).collect();
        let total_kills: u32 = self.players.values().filter(|p| p.seated).map(|p| p.kills).sum();
        let mut v = json!({
            "table": table, "feed": feed, "total_kills": total_kills,
            "health_packs": if live { self.health.len() } else { 0 },
            "guns_down": if live { self.weapons.len() } else { 0 },
            "round": self.round_id, "seated": seated, "queued": queued, "max": MAX_PLAYERS,
            "min": self.min_players, "joinable_now": joinable_now, "kill_target": self.kill_target,
            "round_secs": ROUND.as_secs(), "join_window_secs": JOIN_WINDOW.as_secs(),
            "leaders": if matches!(self.phase, Phase::Live { .. }) { json!(leaders) } else { json!([]) },
            "players": players, "last_results": self.last_results,
        });
        merge(&mut v, self.phase_json(now));
        v
    }
}

/// A position or a direction on the wire: centimetres are plenty, and an f32
/// widened to JSON otherwise prints as -31.600000381469727.
fn r2(v: f32) -> f64 { (v as f64 * 100.0).round() / 100.0 }

fn merge(into: &mut Value, from: Value) {
    if let (Some(a), Value::Object(b)) = (into.as_object_mut(), from) {
        for (k, v) in b { a.insert(k, v); }
    }
}

fn send(tx: &UnboundedSender<String>, msg: String) {
    let _ = tx.send(msg);
}

#[cfg(test)]
mod tests {
    use super::*;

    type Rx = mpsc::UnboundedReceiver<String>;

    fn drain(rx: &mut Rx) -> Vec<Value> {
        let mut out = Vec::new();
        while let Ok(m) = rx.try_recv() { out.push(serde_json::from_str(&m).unwrap()); }
        out
    }
    fn of(msgs: &[Value], kind: &str) -> Vec<Value> {
        msgs.iter().filter(|m| m["type"] == kind).cloned().collect()
    }
    fn join(s: &mut FfaServer, w: &str, now: Instant) -> Rx {
        let (tx, rx) = mpsc::unbounded_channel();
        s.handle(ServerMsg::Join { wallet: w.into(), name: w.into(), gun: "assault_rifle".into(), sidearm: "sidearm".into(), tx }, now);
        rx
    }
    /// Two players in a live round, standing `gap` metres apart, shields down.
    fn live_pair(gap: f32) -> (FfaServer, Instant, Rx, Rx) {
        let mut s = FfaServer::new(2);
        let t0 = Instant::now();
        let mut a = join(&mut s, "a", t0);
        let mut b = join(&mut s, "b", t0);
        s.handle(ServerMsg::Tick, t0); // → countdown
        let t1 = t0 + COUNTDOWN;
        s.handle(ServerMsg::Tick, t1); // → live
        assert!(matches!(s.phase, Phase::Live { .. }));
        for (w, x) in [("a", 0.0), ("b", gap)] {
            s.handle(ServerMsg::State { wallet: w.into(), s: StateIn { x, y: 1.6, z: 0.0, firing: true, ..Default::default() } }, t1);
        }
        drain(&mut a); drain(&mut b);
        (s, t1 + Duration::from_secs(3), a, b)
    }

    #[test]
    fn a_round_needs_the_minimum_then_counts_down_then_goes_live() {
        let mut s = FfaServer::new(2);
        let t0 = Instant::now();
        let mut a = join(&mut s, "a", t0);
        s.handle(ServerMsg::Tick, t0);
        assert_eq!(s.phase, Phase::Lobby, "one player is not a round");
        let _b = join(&mut s, "b", t0);
        s.handle(ServerMsg::Tick, t0);
        assert!(matches!(s.phase, Phase::Countdown { .. }));
        s.handle(ServerMsg::Tick, t0 + COUNTDOWN);
        assert!(matches!(s.phase, Phase::Live { .. }));
        let msgs = drain(&mut a);
        assert_eq!(of(&msgs, "welcome")[0]["seated"], true);
        let spawn = &of(&msgs, "spawn")[0];
        assert_eq!(spawn["guns"][0], "assault_rifle", "you drop in with your own gun");
        assert!(DROP_ZONES.iter().any(|z| z.0 == spawn["zone"]));
    }

    #[test]
    fn the_countdown_cancels_if_people_leave() {
        let mut s = FfaServer::new(2);
        let t0 = Instant::now();
        let _a = join(&mut s, "a", t0);
        let _b = join(&mut s, "b", t0);
        s.handle(ServerMsg::Tick, t0);
        s.handle(ServerMsg::Leave { wallet: "b".into(), deliberate: true }, t0);
        s.handle(ServerMsg::Tick, t0 + Duration::from_secs(1));
        assert_eq!(s.phase, Phase::Lobby);
    }

    #[test]
    fn a_late_joiner_drops_straight_in_inside_the_window_and_queues_after_it() {
        let (mut s, now, _a, _b) = live_pair(10.0);
        let mut c = join(&mut s, "c", now);
        let msgs = drain(&mut c);
        assert_eq!(of(&msgs, "welcome")[0]["seated"], true);
        assert_eq!(of(&msgs, "spawn").len(), 1, "inside the join window you drop in at once");

        let late = now + JOIN_WINDOW;
        let mut d = join(&mut s, "d", late);
        let msgs = drain(&mut d);
        assert_eq!(of(&msgs, "welcome")[0]["seated"], false, "after the window you wait for the next round");
        assert!(of(&msgs, "spawn").is_empty());
    }

    #[test]
    fn a_full_round_queues_the_next_person_who_then_gets_the_next_round() {
        let mut s = FfaServer::new(2);
        let t0 = Instant::now();
        let mut rxs = Vec::new();
        for i in 0..MAX_PLAYERS { rxs.push(join(&mut s, &format!("p{i}"), t0)); }
        let mut extra = join(&mut s, "extra", t0);
        assert_eq!(of(&drain(&mut extra), "welcome")[0]["seated"], false);

        // The round runs and ends; one of the seated players has gone home.
        s.handle(ServerMsg::Tick, t0);
        let live = t0 + COUNTDOWN;
        s.handle(ServerMsg::Tick, live);
        s.handle(ServerMsg::Leave { wallet: "p3".into(), deliberate: true }, live);
        s.handle(ServerMsg::Tick, live + ROUND);
        assert!(matches!(s.phase, Phase::Results { .. }));
        s.handle(ServerMsg::Tick, live + ROUND + RESULTS);
        assert_eq!(s.phase, Phase::Lobby);
        assert!(s.players["extra"].seated, "the queue moves up into the free seat");
    }

    #[test]
    fn the_server_prices_hits_and_a_kill_drops_the_victims_gun() {
        let (mut s, mut now, mut a, mut b) = live_pair(5.0);
        // An assault rifle in the torso: 18 × 1.1 ≈ 20 a round, so five to kill.
        for _ in 0..5 {
            now += Duration::from_millis(400);
            s.handle(ServerMsg::Hit { wallet: "a".into(), h: HitIn { target: "b".into(), part: "torso".into(), pellets: 1, slot: 0 } }, now);
        }
        let bm = drain(&mut b);
        let hurts = of(&bm, "hurt");
        assert_eq!(hurts.len(), 5);
        assert_eq!(hurts[0]["dmg"], 20.0);
        assert!(!s.players["b"].alive);
        let am = drain(&mut a);
        let kill = &of(&am, "kill")[0];
        assert_eq!(kill["killer"], "a");
        assert_eq!(s.players["a"].kills, 1);
        assert_eq!(s.weapons.len(), 1, "b's rifle is on the floor");
        assert_eq!(s.weapons[0].gun, "assault_rifle");

        // And b comes back after the respawn delay, somewhere on the map.
        s.handle(ServerMsg::Tick, now + RESPAWN);
        assert!(s.players["b"].alive);
        assert_eq!(of(&drain(&mut b), "spawn").len(), 1);
    }

    #[test]
    fn a_player_still_loading_cant_be_hurt_then_gets_a_fresh_shield_when_ready() {
        let (mut s, now, _a, mut b) = live_pair(5.0);
        let hit = |s: &mut FfaServer, t: Instant| s.handle(ServerMsg::Hit { wallet: "a".into(), h: HitIn { target: "b".into(), part: "torso".into(), pellets: 1, slot: 0 } }, t);
        // b reloads the page mid-round: their game loads again.
        s.players.get_mut("b").unwrap().entering_until = Some(now + ENTER_GRACE);
        hit(&mut s, now);
        assert!(of(&drain(&mut b), "hurt").is_empty(), "still loading");
        let ready = now + Duration::from_secs(10);
        s.handle(ServerMsg::Ready { wallet: "b".into() }, ready);
        hit(&mut s, ready + Duration::from_secs(1));
        assert!(of(&drain(&mut b), "hurt").is_empty(), "the spawn shield runs from ready");
        hit(&mut s, ready + SPAWN_SHIELD + Duration::from_secs(1));
        assert_eq!(of(&drain(&mut b), "hurt").len(), 1);
    }

    #[test]
    fn loading_grace_runs_out_even_without_ready() {
        let (mut s, now, _a, mut b) = live_pair(5.0);
        s.players.get_mut("b").unwrap().entering_until = Some(now + ENTER_GRACE);
        s.handle(ServerMsg::Hit { wallet: "a".into(), h: HitIn { target: "b".into(), part: "torso".into(), pellets: 1, slot: 0 } }, now + ENTER_GRACE + Duration::from_secs(1));
        assert_eq!(of(&drain(&mut b), "hurt").len(), 1);
    }

    #[test]
    fn nobody_lands_hits_faster_than_their_gun_fires() {
        let (mut s, now, _a, mut b) = live_pair(5.0);
        for _ in 0..20 {
            s.handle(ServerMsg::Hit { wallet: "a".into(), h: HitIn { target: "b".into(), part: "leg".into(), pellets: 1, slot: 0 } }, now);
        }
        assert_eq!(of(&drain(&mut b), "hurt").len(), FIRE_BURST as usize, "a burst is capped at the bucket");
    }

    #[test]
    fn hits_out_of_range_from_the_dead_or_on_a_fresh_spawn_do_nothing() {
        let (mut s, now, _a, mut b) = live_pair(MAX_HIT_RANGE + 5.0);
        s.handle(ServerMsg::Hit { wallet: "a".into(), h: HitIn { target: "b".into(), part: "head".into(), pellets: 1, slot: 0 } }, now);
        assert!(of(&drain(&mut b), "hurt").is_empty(), "too far");

        let (mut s, now, _a, mut b) = live_pair(5.0);
        s.players.get_mut("b").unwrap().shield = true;
        s.players.get_mut("b").unwrap().spawned_at = now;
        s.handle(ServerMsg::Hit { wallet: "a".into(), h: HitIn { target: "b".into(), part: "head".into(), pellets: 1, slot: 0 } }, now);
        assert!(of(&drain(&mut b), "hurt").is_empty(), "spawn shield");

        let (mut s, now, _a, mut b) = live_pair(5.0);
        s.players.get_mut("a").unwrap().alive = false;
        s.handle(ServerMsg::Hit { wallet: "a".into(), h: HitIn { target: "b".into(), part: "head".into(), pellets: 1, slot: 0 } }, now);
        assert!(of(&drain(&mut b), "hurt").is_empty(), "the dead don't shoot");
    }

    #[test]
    fn picking_up_a_gun_swaps_it_into_your_hands_for_this_life_only() {
        let (mut s, now, mut a, _b) = live_pair(5.0);
        s.drop_gun("rift_lance".into(), 1.0, 0.0, 0.0, now);
        let id = s.weapons[0].id;
        s.handle(ServerMsg::TakeWeapon { wallet: "a".into(), id, slot: 0 }, now);
        assert_eq!(s.players["a"].guns[0], "rift_lance");
        assert_eq!(of(&drain(&mut a), "took_weapon")[0]["gun"], "rift_lance");
        assert_eq!(s.weapons.len(), 1, "your old rifle is left in its place");
        assert_eq!(s.weapons[0].gun, "assault_rifle");
        assert_eq!(s.players["a"].own[0], "assault_rifle", "it never becomes yours");

        // Too far away: no.
        s.drop_gun("seraph_lmg".into(), 40.0, 0.0, 0.0, now);
        let far = s.weapons.last().unwrap().id;
        s.handle(ServerMsg::TakeWeapon { wallet: "a".into(), id: far, slot: 0 }, now);
        assert_eq!(s.players["a"].guns[0], "rift_lance");

        // Dying and coming back resets you to your own loadout.
        s.players.get_mut("a").unwrap().alive = false;
        s.spawn_player("a", now);
        assert_eq!(s.players["a"].guns[0], "assault_rifle");
    }

    #[test]
    fn health_packs_stack_without_a_cap_and_heal_on_use() {
        let (mut s, mut now, mut a, _b) = live_pair(5.0);
        assert_eq!(s.health.len(), HEALTH_LIVE);
        for _ in 0..3 {
            let pack = &s.health[0];
            let (x, z) = HEALTH_SPOTS[pack.spot];
            let id = pack.id;
            s.handle(ServerMsg::State { wallet: "a".into(), s: StateIn { x, y: 1.6, z, ..Default::default() } }, now);
            s.handle(ServerMsg::TakeHealth { wallet: "a".into(), id }, now);
        }
        assert_eq!(s.players["a"].medkits, 3);
        assert_eq!(s.health.len(), HEALTH_LIVE - 3);
        s.handle(ServerMsg::Tick, now + HEALTH_RESPAWN);
        assert_eq!(s.health.len(), HEALTH_LIVE, "taken packs come back somewhere");

        s.players.get_mut("a").unwrap().hp = 30.0;
        s.handle(ServerMsg::UseMedkit { wallet: "a".into() }, now);
        assert_eq!(s.players["a"].hp, 65.0);
        s.handle(ServerMsg::UseMedkit { wallet: "a".into() }, now);
        assert_eq!(s.players["a"].hp, 65.0, "a short cooldown between uses");
        now += MEDKIT_COOLDOWN;
        s.handle(ServerMsg::UseMedkit { wallet: "a".into() }, now);
        assert_eq!(s.players["a"].hp, 100.0);
        assert_eq!(s.players["a"].medkits, 1);
        assert!(of(&drain(&mut a), "healed").len() == 2);
    }

    #[test]
    fn reaching_the_kill_target_ends_the_round() {
        let (mut s, now, _a, _b) = live_pair(5.0);
        s.players.get_mut("a").unwrap().kills = KILL_TARGET - 1;
        s.kill("a", "b", "assault_rifle", false, now);
        assert!(matches!(s.phase, Phase::Results { .. }));
        let res = s.last_results.as_ref().unwrap();
        assert_eq!(res["winner"]["id"], "a");
        assert_eq!(res["by"], "kills");
    }

    #[test]
    fn spectators_see_the_table_and_the_kill_feed() {
        let (mut s, now, _a, _b) = live_pair(5.0);
        s.kill("a", "b", "marksman", true, now);
        let st = s.status(now + Duration::from_secs(2));
        let table = st["table"].as_array().unwrap();
        assert_eq!(table.len(), 2);
        assert_eq!(table[0]["id"], "a");
        assert_eq!(table[0]["kills"], 1);
        assert_eq!(table[0]["headshots"], 1);
        assert_eq!(table[0]["streak"], 1);
        assert_eq!(table[1]["alive"], false);
        assert!(table[1]["respawn_in"].as_f64().unwrap() > 0.0);
        assert_eq!(st["feed"][0]["gun"], "marksman");
        assert_eq!(st["feed"][0]["ago"], 2);
        assert_eq!(st["total_kills"], 1);
    }

    #[test]
    fn when_time_runs_out_most_kills_wins_and_nobody_wins_on_zero() {
        let (mut s, now, _a, _b) = live_pair(5.0);
        s.players.get_mut("b").unwrap().kills = 3;
        s.handle(ServerMsg::Tick, now + ROUND);
        let res = s.last_results.as_ref().unwrap();
        assert_eq!(res["winner"]["id"], "b");
        assert_eq!(res["by"], "time");

        let (mut s, now, _a, _b) = live_pair(5.0);
        s.handle(ServerMsg::Tick, now + ROUND);
        assert!(s.last_results.as_ref().unwrap()["winner"].is_null(), "0-0 is a draw");
    }

    #[test]
    fn a_dropped_connection_keeps_the_seat_for_a_moment() {
        let (mut s, now, _a, _b) = live_pair(5.0);
        s.handle(ServerMsg::Leave { wallet: "b".into(), deliberate: false }, now);
        assert!(s.players.contains_key("b"));
        let mut b2 = join(&mut s, "b", now + Duration::from_secs(5));
        let msgs = drain(&mut b2);
        assert_eq!(of(&msgs, "welcome")[0]["seated"], true);
        assert_eq!(of(&msgs, "spawn").len(), 1, "back in the same game");

        s.handle(ServerMsg::Leave { wallet: "b".into(), deliberate: false }, now);
        s.handle(ServerMsg::Tick, now + RECONNECT_GRACE);
        assert!(!s.players.contains_key("b"), "the seat is given up after the grace");
    }

    #[test]
    fn every_drop_point_and_health_spot_is_inside_the_map() {
        let (minx, maxx, minz, maxz) = BOUNDS;
        let all = DROP_ZONES.iter().flat_map(|z| z.1.iter()).chain(HEALTH_SPOTS.iter());
        for &(x, z) in all {
            assert!(x > minx && x < maxx && z > minz && z < maxz, "({x}, {z}) is off the map");
        }
        assert!(DROP_ZONES.len() >= 10);
        assert!(HEALTH_SPOTS.len() >= HEALTH_LIVE);
    }

    #[test]
    fn status_reports_what_a_visitor_needs_to_join() {
        let mut s = FfaServer::new(2);
        let t0 = Instant::now();
        let st = s.status(t0);
        assert_eq!(st["phase"], "lobby");
        assert_eq!(st["joinable_now"], true);
        let _a = join(&mut s, "a", t0);
        let _b = join(&mut s, "b", t0);
        s.handle(ServerMsg::Tick, t0);
        let st = s.status(t0);
        assert_eq!(st["phase"], "countdown");
        assert_eq!(st["seated"], 2);
        assert!(st["starts_in"].as_f64().unwrap() > 29.0);
    }
}
