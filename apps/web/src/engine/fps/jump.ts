/**
 * @module fps/jump
 * @description The player's vertical axis: jumping, falling, standing on top of
 * crates and stepping (or jumping) back down.
 *
 * Until this existed the player was pinned to y = 0 and every box blocked them at
 * any height. Now the body has a FEET height:
 *  - boxes whose top is at or below your feet are FLOOR, not walls — you can walk
 *    across a crate you are standing on, and walk off its edge;
 *  - boxes taller than that still block, so walls stay walls;
 *  - a jump reaches about JUMP_APEX; jumping INTO a crate whose top is within
 *    MANTLE_REACH of your feet climbs you onto it (the 1.2–1.5 m cover crates are
 *    reachable that way, 4 m walls are not).
 *
 * Pure and frame-rate independent enough to unit test; the scene owns the state.
 */
import type { CoverBox } from './FpsSim';

/** m/s². Snappier than real gravity: arcade jumps feel floaty at 9.8. */
export const GRAVITY = 24;
/** Peak height of a standing jump (m). */
export const JUMP_APEX = 1.0;
/** Take-off speed that reaches JUMP_APEX under GRAVITY. */
export const JUMP_SPEED = Math.sqrt(2 * GRAVITY * JUMP_APEX);
/** A ledge this far above your feet is walked onto without jumping (kerbs, steps). */
export const STEP_UP = 0.3;
/** While airborne, a crate top up to this far above your feet can be climbed. */
export const MANTLE_REACH = 0.75;
/** How long a climb takes from catching the ledge to standing on top (s). A
 *  higher ledge takes a little longer — you are hauling more of yourself up. */
export const MANTLE_BASE_S = 0.34;
export const MANTLE_PER_M_S = 0.16;
/** How far past the lip the climb carries you, so you finish standing ON the top. */
const MANTLE_INSET = 0.5;
/** Head clearance: a box whose bottom is at least this far above the feet is
 *  overhead (a floor slab, a lintel) — you walk under it, and it caps a jump. */
export const BODY_H = 1.75;
/** Grace after walking off an edge in which a jump still counts (forgiving on touch). */
export const COYOTE_S = 0.1;
/** A tap of JUMP this long before landing still jumps on touchdown. */
export const JUMP_BUFFER_S = 0.12;

export interface JumpState {
  /** Height of the soles of the feet (0 = the floor). */
  feetY: number;
  /** Vertical speed, m/s (+ up). */
  vy: number;
  grounded: boolean;
  /** Seconds since last on solid ground (coyote time). */
  airTime: number;
  /** Seconds left on a buffered jump press. */
  jumpBuffer: number;
  /** A climb in progress (null otherwise). While it runs it owns the body: the
   *  scene takes position from `mantlePos` and ignores move input. */
  mantle: Mantle | null;
}

/** A ledge climb: catch → haul up → roll forward onto the top. */
export interface Mantle {
  t: number; dur: number;
  x0: number; z0: number; y0: number;
  x1: number; z1: number; y1: number;
}

export function initialJumpState(): JumpState {
  return { feetY: 0, vy: 0, grounded: true, airTime: 0, jumpBuffer: 0, mantle: null };
}

/** Slow-fast-slow: the hands take the weight (a beat at the catch), the pull,
 *  then settling the hips at the top. */
const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/**
 * Where a climb has the body at progress `p` (0..1). The two halves of a real
 * climb, overlapped: the HAUL (rising to the ledge) runs over the first 60%,
 * easing in from the catch; the ROLL forward over the lip only starts at 55%,
 * once the hips are at the top — so the body clears the edge, never moves
 * through it.
 */
export function mantlePose(m: Mantle, p: number): { x: number; z: number; y: number } {
  const up = easeInOutSine(Math.min(1, p / 0.6));
  const fwd = easeInOut(Math.max(0, Math.min(1, (p - 0.55) / 0.45)));
  return {
    x: m.x0 + (m.x1 - m.x0) * fwd,
    z: m.z0 + (m.z1 - m.z0) * fwd,
    y: m.y0 + (m.y1 - m.y0) * up,
  };
}

/** Start a climb onto box `c` from (x,z): finish MANTLE_INSET inside the face
 *  you are at (the nearest one), clamped so you never end past the far side. */
export function beginMantle(s: JumpState, x: number, z: number, c: CoverBox): Mantle {
  const hx = c.w / 2, hz = c.d / 2;
  const dx = x - c.x, dz = z - c.z;
  // Which face: the one the body is furthest outside of (relative to its size).
  const onX = Math.abs(dx) - hx > Math.abs(dz) - hz;
  let x1 = x, z1 = z;
  if (onX) x1 = c.x + Math.sign(dx || 1) * Math.max(0, hx - Math.min(MANTLE_INSET, hx));
  else z1 = c.z + Math.sign(dz || 1) * Math.max(0, hz - Math.min(MANTLE_INSET, hz));
  // Keep the along-face coordinate on the box, too (a corner catch).
  x1 = Math.max(c.x - hx + 0.05, Math.min(c.x + hx - 0.05, x1));
  z1 = Math.max(c.z - hz + 0.05, Math.min(c.z + hz - 0.05, z1));
  const rise = Math.max(0, c.h - s.feetY);
  const m: Mantle = { t: 0, dur: MANTLE_BASE_S + MANTLE_PER_M_S * rise, x0: x, z0: z, y0: s.feetY, x1, z1, y1: c.h };
  s.mantle = m;
  s.vy = 0;
  s.grounded = false;
  return m;
}

/** Is (x,z) over the top face of box `c`? `r` lets a body stand on the edge. */
function over(c: CoverBox, x: number, z: number, r: number): boolean {
  return Math.abs(x - c.x) <= c.w / 2 + r && Math.abs(z - c.z) <= c.d / 2 + r;
}

/**
 * The highest surface under (x,z) that a body with its feet at `feetY` can be
 * standing on: the floor, or the top of any box no more than STEP_UP above the
 * feet. That is exactly the set `solidBoxesFor` lets you move into, so a box is
 * always one or the other — never neither, which would let you sink into it.
 * Taller boxes are obstacles, not floor.
 */
export function groundHeightAt(x: number, z: number, feetY: number, boxes: readonly CoverBox[], r = 0.2): number {
  let g = 0;
  for (const c of boxes) {
    if (c.h <= feetY + STEP_UP && c.h > g && over(c, x, z, r)) g = c.h;
  }
  return g;
}

/**
 * The boxes that block HORIZONTAL movement for feet at `feetY`: everything whose
 * top is more than STEP_UP above them. Returns the input array itself when the
 * player is on the floor and nothing is low enough to step over, so the common
 * case allocates nothing.
 */
export function solidBoxesFor(feetY: number, boxes: readonly CoverBox[]): readonly CoverBox[] {
  const limit = feetY + STEP_UP;
  const head = feetY + BODY_H;
  let all = true;
  for (const c of boxes) if (c.h <= limit || (c.y0 ?? 0) >= head) { all = false; break; }
  return all ? boxes : boxes.filter((c) => c.h > limit && (c.y0 ?? 0) < head);
}

/**
 * The lowest underside above a body with its feet at `feetY` at (x,z): the ceiling a
 * jump bumps its head on. Infinity in the open.
 */
export function ceilingAt(x: number, z: number, feetY: number, boxes: readonly CoverBox[], r = 0.2): number {
  let top = Infinity;
  for (const c of boxes) {
    const b = c.y0 ?? 0;
    if (b > feetY + 0.5 && b < top && over(c, x, z, -r * 0.5)) top = b;
  }
  return top;
}

/**
 * The crate you are pressing into, if you could climb it from here: its top is
 * above a step but within MANTLE_REACH of your feet, and you are right at its face.
 */
export function mantleTarget(x: number, z: number, feetY: number, boxes: readonly CoverBox[], reach = 0.45): CoverBox | null {
  let best: CoverBox | null = null;
  for (const c of boxes) {
    const rise = c.h - feetY;
    if (rise <= STEP_UP || rise > MANTLE_REACH) continue;
    if ((c.y0 ?? 0) > feetY + 0.3) continue; // a slab overhead is not a ledge
    if (!over(c, x, z, reach)) continue;
    if (!best || c.h < best.h) best = c;
  }
  return best;
}

/**
 * Advance the vertical axis one frame, AFTER horizontal movement has put the body
 * at (x,z). `jumpPressed` is this frame's edge (not the held state); `pushing` is
 * whether the player is steering into whatever is in front of them (mantle needs
 * intent — brushing a crate mid-air shouldn't haul you onto it).
 *
 * Returns what happened this frame so the scene can play sounds and land the camera.
 */
export interface JumpStep {
  jumped: boolean;
  landed: boolean;
  /** A climb started this frame. */
  mantled: boolean;
  /** A climb finished this frame (you are now standing on top). */
  climbed: boolean;
  fallSpeed: number;
  /** While climbing (and on the frame it ends): where the climb puts the body.
   *  The caller must use this instead of its own movement. */
  pos: { x: number; z: number } | null;
}

export function stepJump(
  s: JumpState, dt: number, x: number, z: number,
  boxes: readonly CoverBox[], jumpPressed: boolean, pushing: boolean,
): JumpStep {
  let jumped = false, landed = false, mantled = false, fallSpeed = 0, climbed = false;

  // A climb in progress owns the body until it finishes on the top.
  if (s.mantle) {
    const m = s.mantle;
    m.t = Math.min(m.dur, m.t + dt);
    const pose = mantlePose(m, m.t / m.dur);
    s.feetY = pose.y;
    if (m.t >= m.dur) {
      s.mantle = null;
      s.feetY = m.y1; s.vy = 0; s.grounded = true; s.airTime = 0; s.jumpBuffer = 0;
      climbed = true;
    }
    return { jumped, landed, mantled, fallSpeed, climbed, pos: { x: pose.x, z: pose.z } };
  }

  if (jumpPressed) s.jumpBuffer = JUMP_BUFFER_S;
  else s.jumpBuffer = Math.max(0, s.jumpBuffer - dt);

  // Take off — from the ground, or just after running off an edge.
  if (s.jumpBuffer > 0 && (s.grounded || s.airTime < COYOTE_S) && s.vy <= 0) {
    s.vy = JUMP_SPEED;
    s.grounded = false;
    s.airTime = COYOTE_S; // no double jump off the coyote window
    s.jumpBuffer = 0;
    jumped = true;
  }

  if (s.grounded) {
    // Walked off the edge of whatever we were standing on?
    // Walked onto something a step high → up onto it; walked off an edge → fall.
    const g = groundHeightAt(x, z, s.feetY, boxes);
    if (g < s.feetY - 0.01) { s.grounded = false; s.vy = 0; }
    else { s.feetY = g; s.airTime = 0; }
  }

  if (!s.grounded) {
    s.airTime += dt;
    const prevFeet = s.feetY;
    s.vy -= GRAVITY * dt;
    s.feetY += s.vy * dt;
    // Head meets a ceiling (upstairs slab, lintel): stop rising there.
    if (s.vy > 0) {
      const ceil = ceilingAt(x, z, prevFeet, boxes);
      if (s.feetY + BODY_H > ceil) { s.feetY = Math.max(prevFeet, ceil - BODY_H); s.vy = 0; }
    }
    // Landing: anything we passed down through this frame (tested at the HIGHER of
    // the two heights, so a fast fall can't tunnel through a crate top). A top a
    // little ABOVE the feet counts too — that's coming down onto a ledge you only
    // just cleared, and it lands you on it rather than inside it.
    const g = groundHeightAt(x, z, Math.max(prevFeet, s.feetY), boxes);
    if (s.vy <= 0 && s.feetY <= g) {
      fallSpeed = -s.vy;
      s.feetY = g; s.vy = 0; s.grounded = true; s.airTime = 0;
      landed = true;
    } else if (pushing) {
      // Climb: jumping into a crate you can reach the top of catches its ledge,
      // and the climb (beginMantle) carries you up and over onto it.
      const c = mantleTarget(x, z, s.feetY, boxes);
      if (c) { beginMantle(s, x, z, c); mantled = true; }
    }
  }
  return { jumped, landed, mantled, fallSpeed, climbed, pos: null };
}
