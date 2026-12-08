/**
 * @module GunStats
 * @description Weapon stat blocks for the ranged stat-duel.
 *
 * In the shooter pivot, a fighter's GUN — not their class — is the primary source
 * of combat power. The headless CombatSim resolver consumes these numbers to drive
 * fire cadence, projectile travel, hit chance and damage; class becomes flavour
 * layered on top (e.g. Phantom = longer dodge i-frames, Sentinel = more HP).
 *
 * Guns are class-AGNOSTIC: any fighter can equip any gun. The marketplace sells
 * them by tier, and the PvE Campaign (engine/campaign/levels.ts) gates progression
 * behind acquiring stronger tiers — that demand is the core economic loop.
 *
 * All numbers here are FIRST-PASS and meant to be tuned. `gunDps()` is the headline
 * "power" figure the marketplace sorts/level-gates on. Fire is travel-time, not
 * hitscan, so `projectileSpeed` is a real balance lever: slower rounds are more
 * dodgeable.
 */

export type GunId =
  | 'sidearm' | 'smg' | 'assault_rifle' | 'marksman' | 'legendary'
  // ── SEASONAL weapons (tiers 6-10) ──
  // Priced 3,000-10,000 G$, above the Valor Prototype's 6,000, and every one of them
  // is a genuine upgrade on it — a player paying this much must FEEL it, not read it
  // on a card. Their models are built in code (scene/proceduralGuns.ts) rather than
  // loaded as GLBs.
  | 'ashfall_carbine' | 'warden_repeater' | 'rift_lance' | 'seraph_lmg' | 'ember_halo'
  // ── Weekly weapon drop (2026-12-08) ──
  // A time-limited assault rifle sold only for one calendar week (see
  // add_vanguard_rifle.sql's sale_ends_at), priced below the Valor Prototype but
  // tuned to match its sustained DPS, with a bigger magazine and faster reload —
  // built for clearing more waves per life, which is exactly what decides the
  // School Battle (most total waves wins).
  | 'vanguard_rifle'
  // ── Class weapons: a shotgun and a heavy pistol (built in code, like the seasonals) ──
  | 'breacher' | 'longhorn';

/** What KIND of weapon it is — decides which loadout slot it takes (a pistol is
 *  your swap; everything else is a primary) and how it handles. */
export type GunClass = 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'marksman' | 'lmg';

export interface GunStats {
  id: GunId;
  name: string;
  tier: number;            // 1..5 — marketplace + level gating
  damage: number;          // HP per landed shot (before crit)
  fireRate: number;        // rounds per minute → shot cooldown = 60 / fireRate
  accuracy: number;        // 0..1 hit chance when the target is NOT dodging
  projectileSpeed: number; // m/s — travel-time, not hitscan; lower = easier to dodge
  range: number;           // m of full damage; damage falls off beyond this
  critChance: number;      // 0..1
  critMult: number;        // damage multiplier on a crit
  magazine: number;        // shots before a reload
  reloadTime: number;      // seconds to reload
  /** Projectiles per trigger pull (a shotgun's buckshot). Default 1. `damage` is
   *  PER PELLET, so a point-blank shotgun blast is damage × pellets. */
  pellets?: number;
  /** Extra cone the pellets spread across (rad), on top of the normal spread. */
  pelletSpread?: number;
  /** Seconds to raise it after a swap — light guns snap up, heavy ones don't. */
  swapTime?: number;
  /** Movement speed multiplier while carrying it (an LMG is heavy). Default 1. */
  moveMult?: number;
}

/** The class of every weapon. */
export const GUN_CLASS: Record<GunId, GunClass> = {
  sidearm: 'pistol', longhorn: 'pistol',
  smg: 'smg',
  assault_rifle: 'rifle', legendary: 'rifle', ashfall_carbine: 'rifle', warden_repeater: 'rifle', ember_halo: 'rifle', vanguard_rifle: 'rifle',
  breacher: 'shotgun',
  marksman: 'marksman', rift_lance: 'marksman',
  seraph_lmg: 'lmg',
};

/** Handling by class, for any gun that doesn't set its own. */
const CLASS_HANDLING: Record<GunClass, { swapTime: number; moveMult: number }> = {
  pistol:   { swapTime: 0.14, moveMult: 1.06 },
  smg:      { swapTime: 0.16, moveMult: 1.03 },
  rifle:    { swapTime: 0.2,  moveMult: 1 },
  shotgun:  { swapTime: 0.24, moveMult: 0.97 },
  marksman: { swapTime: 0.28, moveMult: 0.93 },
  lmg:      { swapTime: 0.36, moveMult: 0.86 },
};

/** Raise time after a swap and carry weight, from the gun or its class. */
export function gunHandling(g: GunStats): { swapTime: number; moveMult: number } {
  const c = CLASS_HANDLING[GUN_CLASS[g.id]];
  return { swapTime: g.swapTime ?? c.swapTime, moveMult: g.moveMult ?? c.moveMult };
}

export const isPistol = (id: GunId): boolean => GUN_CLASS[id] === 'pistol';

/**
 * Sustained DPS including reload downtime and expected accuracy/crit — the single
 * "power" number the marketplace sorts and the Campaign gates on.
 */
export function gunDps(g: GunStats): number {
  const secsPerMag = g.magazine / (g.fireRate / 60) + g.reloadTime;
  // A shotgun's shot is its pellets — but the card number assumes not all of them
  // land (spread), roughly 70% at its own range.
  const pelletFactor = g.pellets && g.pellets > 1 ? g.pellets * 0.7 : 1;
  const expectedPerShot = g.damage * pelletFactor * g.accuracy * (1 + g.critChance * (g.critMult - 1));
  return (g.magazine * expectedPerShot) / secsPerMag;
}

export const GUN_CATALOG: Record<GunId, GunStats> = {
  sidearm: {
    id: 'sidearm', name: 'Standard Sidearm', tier: 1,
    damage: 12, fireRate: 180, accuracy: 0.80, projectileSpeed: 22, range: 8,
    critChance: 0.05, critMult: 1.5, magazine: 12, reloadTime: 1.6,
  },
  smg: {
    id: 'smg', name: 'Compact SMG', tier: 2,
    damage: 9, fireRate: 600, accuracy: 0.62, projectileSpeed: 26, range: 7,
    critChance: 0.05, critMult: 1.5, magazine: 30, reloadTime: 2.0,
  },
  assault_rifle: {
    id: 'assault_rifle', name: 'Assault Rifle', tier: 3,
    damage: 18, fireRate: 360, accuracy: 0.72, projectileSpeed: 30, range: 10,
    critChance: 0.08, critMult: 1.6, magazine: 24, reloadTime: 2.2,
  },
  /** Tier 4. Deliberately still slow and per-shot heavy — but it used to sit BELOW
   *  the tier-3 Assault Rifle on sustained damage while costing 2.25x as much, which
   *  in a ranked shop list reads as simply broken. A bigger magazine and a faster
   *  reload lift it above the rifle without touching what makes it a marksman. */
  marksman: {
    id: 'marksman', name: 'Marksman Rifle', tier: 4,
    damage: 52, fireRate: 90, accuracy: 0.90, projectileSpeed: 40, range: 14,
    critChance: 0.15, critMult: 2.0, magazine: 10, reloadTime: 2.2,
  },
  legendary: {
    id: 'legendary', name: 'Valor Prototype', tier: 5,
    damage: 30, fireRate: 480, accuracy: 0.80, projectileSpeed: 34, range: 12,
    critChance: 0.12, critMult: 1.8, magazine: 28, reloadTime: 1.8,
  },

  // ── Seasonal tiers ──────────────────────────────────────────────────────────
  // Each one is BETTER than the Prototype outright, and each is better in a
  // different way, so the choice is a playstyle and not just a bigger number.

  /** 3,000 G$ — bullpup carbine. Fast, accurate, forgiving: the entry seasonal. */
  ashfall_carbine: {
    id: 'ashfall_carbine', name: 'Ashfall Carbine', tier: 6,
    damage: 26, fireRate: 620, accuracy: 0.84, projectileSpeed: 38, range: 13,
    critChance: 0.12, critMult: 1.8, magazine: 32, reloadTime: 1.6,
  },
  /** 4,500 G$ — heavy battle rifle. Hits far harder per shot, slower and deliberate. */
  warden_repeater: {
    id: 'warden_repeater', name: "Warden's Repeater", tier: 7,
    damage: 52, fireRate: 300, accuracy: 0.88, projectileSpeed: 44, range: 18,
    critChance: 0.18, critMult: 2.0, magazine: 20, reloadTime: 2.0,
  },
  /** 6,500 G$ — energy marksman. Enormous per-shot damage at range, punishing to miss. */
  rift_lance: {
    id: 'rift_lance', name: 'Rift Lance', tier: 8,
    damage: 95, fireRate: 150, accuracy: 0.94, projectileSpeed: 60, range: 26,
    critChance: 0.28, critMult: 2.4, magazine: 12, reloadTime: 2.1,
  },
  /** 8,000 G$ — belt-fed LMG. Huge magazine, sustained fire, slow to bring back up. */
  seraph_lmg: {
    id: 'seraph_lmg', name: 'Seraph', tier: 9,
    damage: 34, fireRate: 780, accuracy: 0.80, projectileSpeed: 42, range: 16,
    critChance: 0.14, critMult: 1.8, magazine: 75, reloadTime: 3.4,
  },
  /** 10,000 G$ — the exotic. Best of everything; the reason to save.
   *  Deliberately NOT double the next gun: at 58 damage and a 0.26 crit this landed
   *  near 490 DPS, which killed even deep-wave enemies faster than they can be
   *  reacted to and flattened the whole difficulty curve. Tuned to sit about a third
   *  above the Seraph — clearly the best weapon in the game, without ending it. */
  ember_halo: {
    id: 'ember_halo', name: 'Ember Halo', tier: 10,
    damage: 44, fireRate: 600, accuracy: 0.92, projectileSpeed: 52, range: 22,
    critChance: 0.20, critMult: 2.0, magazine: 40, reloadTime: 1.7,
  },

  /** 1,000 G$, ONE WEEK ONLY. Lands almost exactly on the Valor Prototype's DPS
   *  (~138 vs ~139) for 200 less G$, with an 8-round-bigger magazine and a
   *  faster reload — not a bigger number, a longer uninterrupted burst. Tier is
   *  11 (placed above the Prototype, like every seasonal gun) specifically so
   *  it never trips the Loadout "underGunned" warning against any op, which
   *  only ever issues tiers 2-5 — a warning here would flatly contradict the
   *  "built for this campaign" pitch. */
  vanguard_rifle: {
    id: 'vanguard_rifle', name: 'Vanguard Rifle', tier: 11,
    damage: 24, fireRate: 560, accuracy: 0.80, projectileSpeed: 36, range: 12,
    critChance: 0.14, critMult: 1.8, magazine: 36, reloadTime: 1.7,
  },

  // ── Class weapons ───────────────────────────────────────────────────────────
  /** Pump shotgun. Eight pellets: a room-clearer that owns the doorway and is
   *  useless across a yard. The pump cycle is the fire rate. */
  breacher: {
    id: 'breacher', name: 'Breacher 12', tier: 3,
    damage: 15, fireRate: 72, accuracy: 0.7, projectileSpeed: 30, range: 5,
    critChance: 0.04, critMult: 1.5, magazine: 6, reloadTime: 2.6,
    pellets: 8, pelletSpread: 0.075,
  },
  /** Heavy revolver for the pistol slot. Six rounds that each hit like a marksman's,
   *  with the slow, deliberate rhythm of a single-action. */
  longhorn: {
    id: 'longhorn', name: 'Longhorn .44', tier: 4,
    damage: 46, fireRate: 120, accuracy: 0.88, projectileSpeed: 36, range: 11,
    critChance: 0.18, critMult: 2.0, magazine: 6, reloadTime: 2.3,
  },
};

/** The free starter gun every player owns. */
export const STARTER_GUN_ID: GunId = 'sidearm';

export function getGun(id: GunId): GunStats {
  return GUN_CATALOG[id];
}
