/**
 * @module fps/grenade
 * @description A thrown frag grenade's flight: gravity, bounces off the floor and
 * off walls/crates, then a fuse. Pure, so the arc and the bounces are testable;
 * FpsSim owns the list of live grenades and what the blast does.
 */
import type { CoverBox, Vec3 } from './FpsSim';

export const GRENADE = {
  /** Throw speed along the aim (m/s), plus a lob so a level throw still arcs. */
  SPEED: 13,
  LOB: 3.4,
  GRAVITY: 18,
  /** Seconds from the throw to the bang — long enough to bounce into a room. */
  FUSE: 1.7,
  /** Body radius for collision. */
  R: 0.08,
  /** Energy kept on a bounce (normal axis) and friction on the floor (tangent). */
  BOUNCE: 0.38,
  FLOOR_FRICTION: 0.62,
  /** Blast: lethal near the centre, falling off to nothing at RADIUS. */
  RADIUS: 6,
  /** Flat damage at the centre. Ordinary bodies take the blast as a SHARE of their
   *  health instead (see blastFraction), so it stays a real threat as enemy health
   *  scales up through the campaign; this is the floor for small health pools. */
  DAMAGE: 170,
  /** Share of the blast a boss takes: a boss is a fight, not one throw. */
  BOSS_MULT: 0.25,
  /** Your own grenade is a real danger: most of what it does to them. */
  SELF_MULT: 0.8,
  /** Minimum time between throws (s). */
  COOLDOWN: 0.6,
} as const;

export interface LiveGrenade {
  id: number;
  pos: Vec3;
  vel: Vec3;
  explodeAt: number;
  /** Came out of the player's paid stock (vs a free pickup) — the server deducts it. */
  fromStock: boolean;
}

/** Where a throw leaves the hand: a little ahead of the eye so it doesn't start inside you. */
export function throwOrigin(eye: Vec3, dir: Vec3): Vec3 {
  return [eye[0] + dir[0] * 0.4, eye[1] - 0.15 + dir[1] * 0.4, eye[2] + dir[2] * 0.4];
}

/** Initial velocity for a throw along `dir` (unit) — the aim plus a lob. */
export function throwVelocity(dir: Vec3): Vec3 {
  return [dir[0] * GRENADE.SPEED, dir[1] * GRENADE.SPEED + GRENADE.LOB, dir[2] * GRENADE.SPEED];
}

/**
 * Advance one grenade by `dt`. Sub-steps so a fast throw can't skip through a
 * thin wall in one frame.
 */
export function stepGrenade(g: LiveGrenade, dt: number, boxes: readonly CoverBox[]): void {
  const steps = Math.max(1, Math.ceil((Math.hypot(g.vel[0], g.vel[1], g.vel[2]) * dt) / 0.15));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    g.vel[1] -= GRENADE.GRAVITY * h;
    const px = g.pos[0], pz = g.pos[2];
    g.pos[0] += g.vel[0] * h;
    g.pos[1] += g.vel[1] * h;
    g.pos[2] += g.vel[2] * h;

    // Floor.
    if (g.pos[1] < GRENADE.R) {
      g.pos[1] = GRENADE.R;
      if (g.vel[1] < 0) g.vel[1] = -g.vel[1] * GRENADE.BOUNCE;
      if (Math.abs(g.vel[1]) < 0.6) g.vel[1] = 0; // settle instead of buzzing
      g.vel[0] *= GRENADE.FLOOR_FRICTION ** (h * 10);
      g.vel[2] *= GRENADE.FLOOR_FRICTION ** (h * 10);
    }

    // Walls and crates: bounce off whichever face it came through.
    for (const c of boxes) {
      const hx = c.w / 2 + GRENADE.R, hz = c.d / 2 + GRENADE.R;
      const dx = g.pos[0] - c.x, dz = g.pos[2] - c.z;
      if (Math.abs(dx) >= hx || Math.abs(dz) >= hz || g.pos[1] >= c.h + GRENADE.R) continue;
      const bottom = c.y0 ?? 0;
      if (bottom > 0 && g.pos[1] <= bottom - GRENADE.R) continue; // passing under a slab
      // Came up into the underside of a slab: knock it back down.
      if (bottom > 0 && g.vel[1] > 0 && g.pos[1] - g.vel[1] * h <= bottom - GRENADE.R) {
        g.pos[1] = bottom - GRENADE.R;
        g.vel[1] = -g.vel[1] * GRENADE.BOUNCE;
        continue;
      }
      // Landed on top of a low crate (came down onto it from above).
      if (g.vel[1] < 0 && g.pos[1] - g.vel[1] * h >= c.h) {
        g.pos[1] = c.h + GRENADE.R;
        g.vel[1] = -g.vel[1] * GRENADE.BOUNCE;
        if (Math.abs(g.vel[1]) < 0.6) g.vel[1] = 0;
        continue;
      }
      // Side face: the axis it crossed this sub-step decides which.
      const wasOutX = Math.abs(px - c.x) >= hx, wasOutZ = Math.abs(pz - c.z) >= hz;
      if (wasOutX || (!wasOutZ && hx - Math.abs(dx) < hz - Math.abs(dz))) {
        g.pos[0] = c.x + Math.sign(dx || 1) * hx;
        g.vel[0] = -g.vel[0] * GRENADE.BOUNCE;
      } else {
        g.pos[2] = c.z + Math.sign(dz || 1) * hz;
        g.vel[2] = -g.vel[2] * GRENADE.BOUNCE;
      }
    }
  }
}

/**
 * Where a throw from `eye` along `dir` (unit) will be when it goes off: the same
 * flight the sim runs (same start, velocity, bounces and fuse), sampled for the
 * hold-to-aim arc. `points` is the path; `end` is the blast centre.
 */
export function predictThrow(eye: Vec3, dir: Vec3, boxes: readonly CoverBox[], step = 1 / 30): { points: Vec3[]; end: Vec3 } {
  const g: LiveGrenade = { id: -1, pos: throwOrigin(eye, dir), vel: throwVelocity(dir), explodeAt: GRENADE.FUSE, fromStock: false };
  const points: Vec3[] = [[g.pos[0], g.pos[1], g.pos[2]]];
  for (let t = 0; t < GRENADE.FUSE - 1e-6; t += step) {
    stepGrenade(g, Math.min(step, GRENADE.FUSE - t), boxes);
    points.push([g.pos[0], g.pos[1], g.pos[2]]);
  }
  return { points, end: [g.pos[0], g.pos[1], g.pos[2]] };
}

/**
 * Share of a body's health the blast takes at distance `d`: lethal up close
 * (inside ~1.5 m), more than half out to ~4.3 m, a third at the very edge, and
 * nothing beyond RADIUS.
 */
export function blastFraction(d: number): number {
  if (d >= GRENADE.RADIUS) return 0;
  const t = 1 - d / GRENADE.RADIUS;
  return Math.min(1, 0.3 + 0.95 * t);
}

/** Blast damage at distance `d` from the centre (0 at RADIUS and beyond). */
export function blastDamage(d: number): number {
  if (d >= GRENADE.RADIUS) return 0;
  const t = 1 - d / GRENADE.RADIUS;
  return GRENADE.DAMAGE * (0.25 + 0.75 * t) * t ** 0.35;
}
