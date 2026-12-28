import { describe, expect, it } from 'vitest';
import { STEP_RANGE, STRIDE, StrideTracker, stepGain } from '../footsteps';

describe('other people\'s footsteps', () => {
  it('a step per stride walked; standing still is silent', () => {
    const t = new StrideTracker();
    let steps = 0;
    for (let f = 0; f <= 600; f++) {
      t.begin();
      if (t.feed('e1', f * 0.02, 0)) steps++;   // 12 m walked
      if (t.feed('e2', 5, 5)) steps += 100;      // never moves
      t.end();
    }
    expect(steps).toBeGreaterThanOrEqual(Math.floor(12 / STRIDE) - 1);
    expect(steps).toBeLessThanOrEqual(Math.ceil(12 / STRIDE));
  });

  it('a teleport is not a footstep, and a body gone from the list is forgotten', () => {
    const t = new StrideTracker();
    t.begin(); t.feed('a', 0, 0); t.end();
    t.begin(); expect(t.feed('a', 30, 0)).toBe(false); t.end();
    t.begin(); t.end();                               // 'a' died / left
    t.begin(); expect(t.feed('a', 60, 0)).toBe(false); t.end(); // a fresh track, no step
  });

  it('loud up close, faint far off, silent past range, louder as they approach', () => {
    expect(stepGain(1)).toBeGreaterThan(0.9);
    expect(stepGain(25)).toBeLessThan(0.12);
    expect(stepGain(STEP_RANGE)).toBe(0);
    let last = 0;
    for (let d = STEP_RANGE; d >= 0; d -= 1) { const g = stepGain(d); expect(g).toBeGreaterThanOrEqual(last); last = g; }
  });
});
