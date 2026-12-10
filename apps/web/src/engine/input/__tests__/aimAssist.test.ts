import { describe, it, expect } from 'vitest';
import { assistPull, ASSIST } from '../aimAssist';

/** Run the pull alone (finger still) for `secs` at `fps`; return the remaining error. */
function settle(err0: number, secs: number, fps: number, firing = true): number {
  let err = err0;
  const dt = 1 / fps;
  for (let i = 0; i < Math.round(secs * fps); i++) err -= assistPull(err, 0, 0, 0, dt, firing)[0];
  return err;
}

describe('mobile aim assist', () => {
  it('never pulls against a finger moving away from the target', () => {
    // Target to the right (+), finger turning left (-): no pull at all.
    expect(assistPull(0.05, 0, -0.01, 0, 1 / 60, true)).toEqual([0, 0]);
    // Finger turning toward it: the pull helps.
    expect(assistPull(0.05, 0, 0.002, 0, 1 / 60, true)[0]).toBeGreaterThan(0);
  });

  it('is capped: it can never turn the view faster than MAX per second', () => {
    for (const fps of [20, 30, 60, 120]) {
      const [y] = assistPull(0.05, 0, 0, 0, 1 / fps, true);
      expect(y * fps).toBeLessThanOrEqual(ASSIST.MAX_FIRE + 1e-9);
    }
  });

  it('feels the same at 20fps and 60fps (rate in real time, not per frame)', () => {
    const slow = settle(0.05, 0.5, 20), fast = settle(0.05, 0.5, 60);
    expect(Math.abs(slow - fast)).toBeLessThan(0.004);
  });

  it('ignores targets outside the narrow cone, and ramps in from its edge', () => {
    expect(assistPull(ASSIST.CONE + 0.01, 0, 0, 0, 1 / 60, true)).toEqual([0, 0]);
    const nearEdge = assistPull(ASSIST.CONE * 0.95, 0, 0, 0, 1 / 60, true)[0];
    const inside = assistPull(ASSIST.CONE * 0.35, 0, 0, 0, 1 / 60, true)[0];
    expect(nearEdge).toBeGreaterThan(0);
    expect(nearEdge).toBeLessThan(inside);
  });

  it('is far gentler than the old per-frame pull', () => {
    // Old: k = min(0.22, 6*dt) of a 10° error per frame at 60fps ≈ 1°/frame = 60°/s.
    const err = 10 * Math.PI / 180;
    const old = err * Math.min(0.22, 6 / 60) * 60;          // rad/s
    const now = assistPull(Math.min(err, ASSIST.CONE * 0.4), 0, 0, 0, 1 / 60, true)[0] * 60;
    expect(now).toBeLessThan(old / 2);
  });
});
