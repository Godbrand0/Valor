/**
 * The small health bar that floats over an enemy's head.
 *
 * Pure numbers only (colour, size, opacity, the damage trail) so the look can
 * be tested and tuned without a renderer. ValorScene decides WHICH enemies get
 * one (alive, on screen, in range, and in plain sight — never through a wall,
 * or the bar would give away where they're hiding) and places them.
 */

/** Past this distance (m) an enemy is too small for a bar to read. */
export const HEALTH_BAR_RANGE = 32;
/** World height the bar is pinned to: just above the helmet. */
export const HEALTH_BAR_Y = 2.05;
/** At most this many bars on screen at once (nearest first). */
export const HEALTH_BAR_POOL = 10;

/** Green when healthy, amber when hurt, red when one or two hits from down. */
export function healthBarColor(frac: number): string {
  if (frac > 0.6) return '#4ade80';
  if (frac > 0.3) return '#fbbf24';
  return '#ef4444';
}

/** Bars shrink with distance so a far enemy's bar doesn't cover its body. */
export function healthBarScale(dist: number): number {
  return Math.max(0.55, Math.min(1.15, 1.35 - dist / 28));
}

/**
 * Untouched enemies get a quieter bar, so the eye goes to the ones you've
 * already hurt. Bars also fade out over the last few metres of range rather
 * than popping off.
 */
export function healthBarOpacity(frac: number, dist: number): number {
  const fade = Math.max(0, Math.min(1, (HEALTH_BAR_RANGE - dist) / 5));
  return (frac >= 0.999 ? 0.6 : 1) * fade;
}

/**
 * The pale "chunk just lost" segment behind the fill: it snaps up to any
 * healing at once, and drains down to the real value at a fixed rate after a
 * hit, so every hit shows how much it took.
 */
export function stepDamageTrail(trail: number, frac: number, dt: number): number {
  if (frac >= trail) return frac;
  return Math.max(frac, trail - dt * 0.9);
}
