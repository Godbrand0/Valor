import type { GunId } from './GunStats';

/**
 * Per-gun FEEL profiles — the presentation half of GunStats.
 *
 * GunStats owns the numbers the sim resolves (damage, cadence, accuracy);
 * this table owns how each weapon reads to the senses: what the shot sounds
 * like, how thick the tracer is, how hard the muzzle light pops, how much the
 * body and camera kick. Every gun should feel like a different machine even
 * before the player reads a single stat. New guns get a row here alongside
 * their GUN_CATALOG entry.
 */

export interface GunShotAudio {
  noiseDur: number; // seconds of the crack noise burst
  hpFreq: number;   // highpass cutoff on the crack — higher = lighter/snappier
  bodyF0: number;   // body punch start frequency (Hz)
  bodyF1: number;   // body punch end frequency (Hz)
  bodyDur: number;  // seconds of the body punch
  vol: number;      // overall loudness 0..1
  thump?: boolean;  // extra sub-bass thump (the big guns)
}

/**
 * How the muzzle climbs, per shot (radians of view). `up` is the climb, `drift` a
 * steady lean to one side (+ = right) that makes a long burst walk the same way
 * every time — learnable, like a real recoil pattern — and `side` the random
 * wobble on top. `recover` is how fast the view settles back (per second).
 */
export interface RecoilPattern {
  up: number;
  drift: number;
  side: number;
  recover: number;
  /** Viewmodel: how far the muzzle rises / rolls in the hands per shot. */
  vmRise: number;
  vmRoll: number;
}

/** The mechanical sound and motion after each shot — the gun's working parts. */
export type GunAction = 'slide' | 'bolt' | 'pump' | 'cylinder' | 'auto' | 'energy';
/** What comes out of the ejection port. */
export type CasingKind = 'pistol' | 'rifle' | 'shell' | 'none';

export interface GunFeelProfile {
  recoil: RecoilPattern;
  action: GunAction;
  casing: CasingKind;
  kick: number;           // 0..1 procedural recoil pulse on the rig per shot
  camShake: number;       // camera shake intensity on the local player's own fire
  camPunch: number;       // camera punch-in on the local player's own fire
  beamScale: number;      // tracer thickness multiplier
  flashScale: number;     // muzzle flash size multiplier
  lightIntensity: number; // muzzle point-light peak intensity
  audio: GunShotAudio;
}

const SEASONAL_FEEL: Record<'ashfall_carbine' | 'warden_repeater' | 'rift_lance' | 'seraph_lmg' | 'ember_halo', GunFeelProfile> = {
  // Carbine: quick and light, a shade fuller than the SMG.
  ashfall_carbine: {
    recoil: { up: 0.0075, drift: 0.0012, side: 0.004, recover: 14, vmRise: 0.9, vmRoll: 0.4 },
    action: 'auto', casing: 'rifle',
    kick: 0.3, camShake: 0.026, camPunch: 0.011,
    beamScale: 1.0, flashScale: 1.0, lightIntensity: 7,
    audio: { noiseDur: 0.045, hpFreq: 1500, bodyF0: 210, bodyF1: 100, bodyDur: 0.06, vol: 0.48 },
  },
  // Battle rifle: heavy, deliberate, real shoulder shove.
  warden_repeater: {
    recoil: { up: 0.022, drift: -0.002, side: 0.006, recover: 9, vmRise: 1.6, vmRoll: 0.7 },
    action: 'bolt', casing: 'rifle',
    kick: 0.72, camShake: 0.055, camPunch: 0.026,
    beamScale: 1.3, flashScale: 1.3, lightIntensity: 10,
    audio: { noiseDur: 0.09, hpFreq: 820, bodyF0: 150, bodyF1: 55, bodyDur: 0.13, vol: 0.72 },
  },
  // Energy DMR: a tight electric snap rather than a bang.
  rift_lance: {
    recoil: { up: 0.026, drift: 0, side: 0.003, recover: 8, vmRise: 1.4, vmRoll: 0.3 },
    action: 'energy', casing: 'none',
    kick: 0.6, camShake: 0.048, camPunch: 0.03,
    beamScale: 1.7, flashScale: 1.5, lightIntensity: 14,
    audio: { noiseDur: 0.07, hpFreq: 2400, bodyF0: 320, bodyF1: 90, bodyDur: 0.16, vol: 0.66 },
  },
  // LMG: relentless low chatter, more rumble than crack.
  seraph_lmg: {
    recoil: { up: 0.0085, drift: 0.0028, side: 0.007, recover: 10, vmRise: 0.8, vmRoll: 0.9 },
    action: 'auto', casing: 'rifle',
    kick: 0.34, camShake: 0.042, camPunch: 0.013,
    beamScale: 1.2, flashScale: 1.25, lightIntensity: 9,
    audio: { noiseDur: 0.05, hpFreq: 950, bodyF0: 160, bodyF1: 70, bodyDur: 0.07, vol: 0.55 },
  },
  // Exotic: bright, fast, unmistakable.
  ember_halo: {
    recoil: { up: 0.008, drift: 0.0008, side: 0.0035, recover: 15, vmRise: 1.0, vmRoll: 0.35 },
    action: 'energy', casing: 'none',
    kick: 0.42, camShake: 0.04, camPunch: 0.02,
    beamScale: 1.45, flashScale: 1.5, lightIntensity: 15,
    audio: { noiseDur: 0.06, hpFreq: 1900, bodyF0: 260, bodyF1: 95, bodyDur: 0.1, vol: 0.62 },
  },
};

export const GUN_FEEL: Record<GunId, GunFeelProfile> = {
  ...SEASONAL_FEEL,
  // Service pistol: clean, medium crack. The baseline everything is tuned against.
  sidearm: {
    recoil: { up: 0.012, drift: 0.001, side: 0.005, recover: 16, vmRise: 1.5, vmRoll: 0.6 },
    action: 'slide', casing: 'pistol',
    kick: 0.35, camShake: 0.03, camPunch: 0.012,
    beamScale: 1, flashScale: 1, lightIntensity: 6,
    audio: { noiseDur: 0.06, hpFreq: 1100, bodyF0: 180, bodyF1: 70, bodyDur: 0.08, vol: 0.55 },
  },
  // SMG: light, snappy chatter — quiet per shot because it fires 10/s.
  smg: {
    recoil: { up: 0.0055, drift: -0.0016, side: 0.006, recover: 17, vmRise: 0.7, vmRoll: 0.5 },
    action: 'auto', casing: 'pistol',
    kick: 0.18, camShake: 0.018, camPunch: 0.007,
    beamScale: 0.8, flashScale: 0.8, lightIntensity: 5,
    audio: { noiseDur: 0.04, hpFreq: 1700, bodyF0: 220, bodyF1: 110, bodyDur: 0.05, vol: 0.4 },
  },
  // AR: fuller, lower crack with real body.
  assault_rifle: {
    recoil: { up: 0.0095, drift: 0.0018, side: 0.0045, recover: 12, vmRise: 1.0, vmRoll: 0.5 },
    action: 'auto', casing: 'rifle',
    kick: 0.45, camShake: 0.035, camPunch: 0.015,
    beamScale: 1.15, flashScale: 1.15, lightIntensity: 8,
    audio: { noiseDur: 0.07, hpFreq: 900, bodyF0: 160, bodyF1: 60, bodyDur: 0.09, vol: 0.6 },
  },
  // Marksman: the BOOM. Long low crack, sub-thump, big flash, hard kick.
  marksman: {
    recoil: { up: 0.03, drift: 0.002, side: 0.004, recover: 7, vmRise: 1.8, vmRoll: 0.5 },
    action: 'bolt', casing: 'rifle',
    kick: 1, camShake: 0.06, camPunch: 0.03,
    beamScale: 1.6, flashScale: 1.7, lightIntensity: 14,
    audio: { noiseDur: 0.12, hpFreq: 500, bodyF0: 120, bodyF1: 42, bodyDur: 0.16, vol: 0.8, thump: true },
  },
  // Pump shotgun: a short brutal BOOM with a deep body, a hard shove and a big
  // muzzle bloom — then the pump racks. Each shot is an event, not a stream.
  breacher: {
    recoil: { up: 0.045, drift: 0, side: 0.01, recover: 6.5, vmRise: 2.2, vmRoll: 1.1 },
    action: 'pump', casing: 'shell',
    kick: 1, camShake: 0.08, camPunch: 0.038,
    beamScale: 0.7, flashScale: 2.1, lightIntensity: 16,
    audio: { noiseDur: 0.14, hpFreq: 420, bodyF0: 110, bodyF1: 38, bodyDur: 0.2, vol: 0.88, thump: true },
  },
  // Heavy revolver: a sharp, loud CRACK that rings, a big flip of the muzzle, and
  // the cylinder clicking round to the next chamber.
  longhorn: {
    recoil: { up: 0.04, drift: 0.003, side: 0.006, recover: 7.5, vmRise: 2.6, vmRoll: 1.3 },
    action: 'cylinder', casing: 'none',
    kick: 0.9, camShake: 0.06, camPunch: 0.03,
    beamScale: 1.3, flashScale: 1.6, lightIntensity: 13,
    audio: { noiseDur: 0.1, hpFreq: 700, bodyF0: 150, bodyF1: 48, bodyDur: 0.14, vol: 0.8, thump: true },
  },
  // Prototype: zappy energy signature — bright crack, high sweep, glowing tracer.
  legendary: {
    recoil: { up: 0.0085, drift: 0, side: 0.004, recover: 14, vmRise: 0.9, vmRoll: 0.3 },
    action: 'energy', casing: 'none',
    kick: 0.4, camShake: 0.03, camPunch: 0.013,
    beamScale: 1.3, flashScale: 1.25, lightIntensity: 10,
    audio: { noiseDur: 0.06, hpFreq: 1400, bodyF0: 320, bodyF1: 90, bodyDur: 0.07, vol: 0.6 },
  },
  // Vanguard Rifle: a fuller, slightly heavier AR — between the service rifle and
  // the battle rifle, not a copy of either.
  vanguard_rifle: {
    recoil: { up: 0.012, drift: 0.0022, side: 0.005, recover: 11, vmRise: 1.15, vmRoll: 0.55 },
    action: 'auto', casing: 'rifle',
    kick: 0.5, camShake: 0.038, camPunch: 0.017,
    beamScale: 1.2, flashScale: 1.2, lightIntensity: 9,
    audio: { noiseDur: 0.075, hpFreq: 860, bodyF0: 155, bodyF1: 58, bodyDur: 0.1, vol: 0.62 },
  },
};
