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
  RADIUS: 5,
  DAMAGE: 170,
  /** Your own grenade is a real danger, but less than to the people it's for. */
  SELF_MULT: 0.5,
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

/** Blast damage at distance `d` from the centre (0 at RADIUS and beyond). */
export function blastDamage(d: number): number {
  if (d >= GRENADE.RADIUS) return 0;
  const t = 1 - d / GRENADE.RADIUS;
  return GRENADE.DAMAGE * (0.25 + 0.75 * t) * t ** 0.35;
}
