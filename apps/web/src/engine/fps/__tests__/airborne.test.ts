import { describe, it, expect } from 'vitest';
import { FpsSim, type FpsInput, type Vec3 } from '../FpsSim';
import { mulberry32 } from '../endless';

/** Jumping makes you harder to hit: the same enemy, the same seed, the same
 *  number of rounds — fewer land while you're in the air. */
function hitRate(airborne: boolean, dist: number): number {
  const sim = new FpsSim({ enemies: [{ pos: [0, -dist] }], respawnEnabled: false, rng: mulberry32(99) });
  const input: FpsInput = {
    firing: false, wantReload: false, origin: [0, 1.6, 0] as Vec3, dir: [0, 0, -1] as Vec3,
    adsFactor: 0, moving: false, crouched: false, airborne,
  };
  let shots = 0, hits = 0;
  for (let i = 0; i < 60 * 120; i++) {
    for (const ev of sim.step(1 / 60, input)) if (ev.kind === 'enemyFire') { shots++; if (ev.hit) hits++; }
    if (!sim.playerAlive) sim.revive();
  }
  expect(shots).toBeGreaterThan(15);
  return hits / shots;
}

describe('airborne evasion', () => {
  it('at range, a jumping player takes clearly fewer hits', () => {
    const grounded = hitRate(false, 14), air = hitRate(true, 14);
    expect(air).toBeLessThan(grounded * 0.7);
  });

  it('it is not immunity: point blank still lands', () => {
    // Measured: 50% grounded vs 23% airborne at 3 m (38% vs 20% at 14 m).
    expect(hitRate(true, 3)).toBeGreaterThan(0.15);
  });
});
