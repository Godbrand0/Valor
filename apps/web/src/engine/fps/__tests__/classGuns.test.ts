import { describe, it, expect } from 'vitest';
import { FpsSim, type FpsInput, type Vec3, type FpsEvent } from '../FpsSim';
import { GUN_CATALOG, GUN_CLASS, gunHandling, gunDps, type GunId } from '../../combat/GunStats';
import { GUN_FEEL } from '../../combat/GunFeel';
import { mulberry32 } from '../endless';

const inp = (o: Partial<FpsInput> = {}): FpsInput => ({
  firing: false, wantReload: false, origin: [0, 1.6, 0] as Vec3, dir: [0, 0, -1] as Vec3,
  adsFactor: 0, moving: false, crouched: false, ...o,
});

/** Damage one trigger pull does to a still, dormant enemy at `dist`. */
function oneShot(gun: GunId, dist: number, seed = 1): { dmg: number; hits: number } {
  const sim = new FpsSim({ loadout: [gun], enemies: [{ pos: [0, -dist], hp: 10000 }], respawnEnabled: false, rng: mulberry32(seed) });
  sim.setAllActive(false);
  // Aim at the chest.
  const dy = 1.15 - 1.6, len = Math.hypot(dy, dist);
  const evs: FpsEvent[] = [];
  evs.push(...sim.step(1 / 60, inp({ firing: true, dir: [0, dy / len, -dist / len] as Vec3 })));
  const hits = evs.filter((e) => e.kind === 'hit');
  return { dmg: 10000 - sim.getEnemies()[0].hp, hits: hits.length };
}

describe('Breacher 12 (pump shotgun)', () => {
  it('one pull fires its pellets as one shot, and point blank is lethal', () => {
    const { dmg, hits } = oneShot('breacher', 3);
    expect(hits).toBeGreaterThan(3);         // several pellets land
    expect(dmg).toBeGreaterThan(100);        // a mook (100 hp) is down in one
  });

  it('is murderous close and weak across a yard', () => {
    let near = 0, far = 0;
    for (let s = 1; s <= 12; s++) { near += oneShot('breacher', 3, s).dmg; far += oneShot('breacher', 16, s).dmg; }
    expect(far).toBeLessThan(near * 0.2);
  });

  it('counts as one shot in your accuracy, not eight', () => {
    const sim = new FpsSim({ loadout: ['breacher'], enemies: [{ pos: [0, -3], hp: 10000 }], respawnEnabled: false, rng: mulberry32(2) });
    sim.setAllActive(false);
    sim.step(1 / 60, inp({ firing: true, dir: [0, -0.15, -0.99] as Vec3 }));
    const st = sim.snapshot().stats;
    expect(st.shotsFired).toBe(1);
    expect(st.hits).toBeLessThanOrEqual(1);
  });
});

describe('Longhorn .44 (heavy revolver)', () => {
  it('is a pistol (your swap slot) that hits far harder than the service pistol', () => {
    expect(GUN_CLASS.longhorn).toBe('pistol');
    expect(GUN_CATALOG.longhorn.damage).toBeGreaterThan(GUN_CATALOG.sidearm.damage * 3);
    expect(gunDps(GUN_CATALOG.longhorn)).toBeGreaterThan(gunDps(GUN_CATALOG.sidearm));
  });
});

describe('every gun has its own character', () => {
  const ids = Object.keys(GUN_CATALOG) as GunId[];

  it('every gun has a class, a feel row, a recoil pattern, an action and a casing', () => {
    for (const id of ids) {
      expect(GUN_CLASS[id], id).toBeTruthy();
      const f = GUN_FEEL[id];
      expect(f.recoil.up, id).toBeGreaterThan(0);
      expect(f.recoil.recover, id).toBeGreaterThan(0);
      expect(f.action, id).toBeTruthy();
      expect(f.casing, id).toBeTruthy();
    }
  });

  it('heavier guns are slower to raise and to move with', () => {
    const h = (id: GunId) => gunHandling(GUN_CATALOG[id]);
    expect(h('sidearm').swapTime).toBeLessThan(h('assault_rifle').swapTime);
    expect(h('assault_rifle').swapTime).toBeLessThan(h('seraph_lmg').swapTime);
    expect(h('sidearm').moveMult).toBeGreaterThan(h('seraph_lmg').moveMult);
  });

  it('the swap raise time follows the gun you swap TO', () => {
    const sim = new FpsSim({ loadout: ['seraph_lmg', 'sidearm'], enemies: [], rng: () => 0 });
    sim.switchGun(1); // up comes the pistol
    let firedAt = -1;
    for (let i = 0; i < 60 && firedAt < 0; i++) {
      for (const e of sim.step(1 / 60, inp({ firing: true }))) if (e.kind === 'fire') firedAt = sim.time;
    }
    expect(firedAt).toBeLessThan(gunHandling(GUN_CATALOG.seraph_lmg).swapTime);
  });

  it('a recoil pattern is learnable: drift has a fixed direction per gun', () => {
    // The kick climbs and drifts the same way each time; only the wobble is random.
    expect(Math.sign(GUN_FEEL.assault_rifle.recoil.drift)).toBe(1);
    expect(Math.sign(GUN_FEEL.smg.recoil.drift)).toBe(-1);
    expect(GUN_FEEL.breacher.recoil.up).toBeGreaterThan(GUN_FEEL.smg.recoil.up * 5);
  });
});
