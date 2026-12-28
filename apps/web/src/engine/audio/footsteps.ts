/**
 * Footsteps for OTHER bodies — enemies today, co-op teammates and multiplayer
 * opponents tomorrow. Pure stride bookkeeping (no WebAudio) so it unit-tests:
 * the scene feeds every body's position each frame and gets back the world
 * points where a foot just landed. FpsAudio.remoteFootstep() then plays each one
 * spatialised, so a far runner is a faint, muffled patter and an approaching one
 * grows louder and sharper on the side they're coming from.
 *
 * Steps come from DISTANCE travelled, not time, so a body that stands still is
 * silent, a walker ticks slowly and a sprinter patters fast, with no velocity
 * field needed on the wire.
 */

/** Metres per footfall. Real strides are ~0.7 m walking, ~1.1 m running. */
export const STRIDE = 1.05;
/** A jump bigger than this between frames is a teleport/respawn, not walking. */
const TELEPORT = 4;

interface Track { x: number; z: number; acc: number; seen: number }

export class StrideTracker {
  private tracks = new Map<string | number, Track>();
  private frame = 0;

  /** Start a frame; call `feed` per body, then `end`. */
  begin(): void { this.frame++; }

  /** Returns true when this body's foot just landed (a step to play at x,z). */
  feed(id: string | number, x: number, z: number, stride = STRIDE): boolean {
    const t = this.tracks.get(id);
    if (!t) {
      // First sighting: offset each body's phase so a squad doesn't march in lockstep.
      this.tracks.set(id, { x, z, acc: hashPhase(id) * stride, seen: this.frame });
      return false;
    }
    const d = Math.hypot(x - t.x, z - t.z);
    t.x = x; t.z = z; t.seen = this.frame;
    if (d > TELEPORT) { t.acc = 0; return false; }
    t.acc += d;
    if (t.acc >= stride) {
      t.acc %= stride;
      return true;
    }
    return false;
  }

  /** Drop bodies not fed this frame (dead, despawned, left the match). */
  end(): void {
    for (const [id, t] of this.tracks) if (t.seen !== this.frame) this.tracks.delete(id);
  }
}

function hashPhase(id: string | number): number {
  const s = String(id);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

/** Footsteps carry less far than gunfire: inaudible past this. */
export const STEP_RANGE = 38;

/** Distance → loudness for a footstep. Quadratic-ish so the approach is obvious:
 *  ~1 at arm's length, ~0.35 at 10 m, a whisper at 25 m, silent at STEP_RANGE. */
export function stepGain(dist: number): number {
  if (dist >= STEP_RANGE) return 0;
  const near = 1 / (1 + (dist / 7) ** 2 * 0.9);
  const edge = 1 - dist / STEP_RANGE;      // fades the tail to exactly zero
  return near * Math.min(1, edge * 2.5);
}

/**
 * How a footfall sounds on each surface. Every step is a HEEL (low-passed thump),
 * a SCUFF (band-passed noise just after it: the sole on the ground) and, on hard
 * or hollow things, a RING (decaying tones: boards knocking, steel plate singing).
 * Gravel adds GRIT, a second scatter of tiny high crunches.
 */
export interface StepVoice {
  heel: { f: number; decay: number; gain: number };
  scuff: { f: number; q: number; gain: number; dur: number };
  ring?: { f: number[]; decay: number; gain: number; wave: OscillatorType };
  grit?: number;
}

export const STEP_VOICES: Record<import('../fps/surfaces').Surface, StepVoice> = {
  grass: { heel: { f: 170, decay: 0.07, gain: 0.55 }, scuff: { f: 3300, q: 0.5, gain: 0.42, dur: 0.17 } },
  dirt: { heel: { f: 220, decay: 0.08, gain: 0.85 }, scuff: { f: 1250, q: 0.8, gain: 0.5, dur: 0.11 } },
  gravel: { heel: { f: 240, decay: 0.07, gain: 0.7 }, scuff: { f: 2700, q: 0.6, gain: 0.6, dur: 0.15 }, grit: 0.45 },
  asphalt: { heel: { f: 300, decay: 0.06, gain: 1 }, scuff: { f: 1800, q: 1.1, gain: 0.34, dur: 0.07 } },
  cobble: { heel: { f: 340, decay: 0.05, gain: 1.05 }, scuff: { f: 2400, q: 1.4, gain: 0.38, dur: 0.06 }, ring: { f: [1450], decay: 0.04, gain: 0.07, wave: 'sine' } },
  concrete: { heel: { f: 320, decay: 0.055, gain: 1 }, scuff: { f: 2000, q: 1.2, gain: 0.4, dur: 0.08 } },
  wood: { heel: { f: 150, decay: 0.11, gain: 1.1 }, scuff: { f: 1400, q: 1, gain: 0.24, dur: 0.07 }, ring: { f: [205, 330], decay: 0.12, gain: 0.3, wave: 'triangle' } },
  tile: { heel: { f: 420, decay: 0.04, gain: 0.9 }, scuff: { f: 3600, q: 2, gain: 0.34, dur: 0.05 }, ring: { f: [2600], decay: 0.035, gain: 0.09, wave: 'sine' } },
  metal: { heel: { f: 260, decay: 0.07, gain: 0.85 }, scuff: { f: 3000, q: 1.5, gain: 0.22, dur: 0.06 }, ring: { f: [520, 1370, 2210], decay: 0.3, gain: 0.22, wave: 'triangle' } },
  stone: { heel: { f: 300, decay: 0.05, gain: 1 }, scuff: { f: 2200, q: 1.2, gain: 0.4, dur: 0.07 }, ring: { f: [1100], decay: 0.04, gain: 0.06, wave: 'sine' } },
};
