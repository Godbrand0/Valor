import { describe, it, expect } from 'vitest';
import { FpsSim, FPS_TUNING, type FpsInput, type Vec3, type RunStats } from '../FpsSim';
import { beaten, mergeBests, bestValues, fmtTime, MIN_SHOTS_FOR_ACCURACY } from '../runCard';

function input(over: Partial<FpsInput> = {}): FpsInput {
  return { firing: false, wantReload: false, origin: [0, 1.6, 0], dir: [0, 0, -1], adsFactor: 1, moving: false, crouched: false, ...over };
}

function killOne(sim: FpsSim): void {
  for (let i = 0; i < 40 && sim.aliveCount() > 0; i++) {
    const e = sim.getEnemies().find((x) => x.alive)!;
    const dir: Vec3 = [e.x, FPS_TUNING.HEAD_Y - 1.6, e.z];
    sim.step(0.3, input({ dir, firing: i % 2 === 0 }));
  }
}

describe('run stats', () => {
  it('a kill counts damage, the streak, the distance and the headshot', () => {
    const sim = new FpsSim({ gunId: 'marksman', enemies: [{ pos: [0, -6], hp: 100 }], rng: () => 0 });
    killOne(sim);
    const s = sim.runStats();
    expect(s.kills).toBe(1);
    expect(s.damageDealt).toBe(100);          // overkill isn't counted
    expect(s.bestStreak).toBe(1);
    expect(s.longestKill).toBeGreaterThan(5);
    expect(s.longestKill).toBeLessThan(7.5);
    expect(s.headshotKills).toBe(1);
    expect(s.accuracy).toBeGreaterThan(0);
    expect(s.accuracy).toBeLessThanOrEqual(1);
  });

  it("a teammate's kill isn't yours", () => {
    const sim = new FpsSim({ gunId: 'sidearm', enemies: [{ pos: [0, -6], hp: 1 }], rng: () => 0 });
    sim.resolveRemoteShot('teammate', [0, 1.6, -3], [0, 0, -1], 0);
    expect(sim.runStats()).toMatchObject({ kills: 0, damageDealt: 0, bestStreak: 0 });
  });

  it('going down ends the streak and stops the clock; a restart starts a new life', () => {
    const sim = new FpsSim({ gunId: 'marksman', enemies: [{ pos: [0, -6], hp: 100 }, { pos: [1, -6], hp: 100 }], rng: () => 0, respawnEnabled: false });
    sim.resetEncounter();
    killOne(sim);
    expect(sim.streak).toBe(2);
    sim.debugKillPlayer();
    const atDeath = sim.timeAlive;
    expect(atDeath).toBeGreaterThan(0);
    sim.step(1, input());
    expect(sim.timeAlive).toBe(atDeath);     // frozen while you're down
    expect(sim.streak).toBe(0);
    expect(sim.runStats().bestStreak).toBe(2);
    expect(sim.runStats().deaths).toBe(1);
    sim.resetEncounter();
    expect(sim.timeAlive).toBe(0);
    expect(sim.runStats().kills).toBe(2);    // the run's totals survive the restart
  });

  it("a second wind's get-up isn't counted as a death", () => {
    const sim = new FpsSim({ gunId: 'sidearm', enemies: [], rng: () => 0 });
    sim.step(2, input());
    sim.debugKillPlayer();
    sim.secondWind();
    expect(sim.runStats().deaths).toBe(0);
    sim.step(1, input());
    expect(sim.timeAlive).toBeCloseTo(3, 5);
  });

  it('armor hits count as damage taken, and as soaked', () => {
    const sim = new FpsSim({ gunId: 'sidearm', enemies: [{ pos: [0, -6] }], rng: () => 0.3, respawnEnabled: false });
    sim.armor = FPS_TUNING.ARMOR.PLATE;
    for (let i = 0; i < 60 * 30 && sim.runStats().damageTaken === 0; i++) sim.step(1 / 60, input());
    const s = sim.runStats();
    expect(s.damageTaken).toBeGreaterThan(0);
    expect(s.armorAbsorbed).toBe(s.damageTaken); // the first hit landed on the plate
  });
});

describe('run card bests', () => {
  const stats = (over: Partial<RunStats> = {}): RunStats => ({
    kills: 10, headshotKills: 3, shotsFired: 50, hits: 25, accuracy: 0.5, damageDealt: 1200,
    damageTaken: 300, armorAbsorbed: 100, bestStreak: 4, longestKill: 21.37, platesFitted: 1,
    grenadesThrown: 1, grenadeKills: 1, pickups: 0, deaths: 1, timeAlive: 90, ...over,
  });

  it('first run: no badges, but it is remembered', () => {
    expect(beaten({}, stats(), 3)).toEqual([]);
    expect(mergeBests({}, stats(), 3)).toMatchObject({ kills: 10, wave: 3, longestKill: 21.4 });
  });

  it('flags only what beat an existing best', () => {
    const prev = mergeBests({}, stats(), 3);
    expect(beaten(prev, stats({ kills: 12, bestStreak: 4 }), 3)).toEqual(['kills']);
    expect(beaten(prev, stats(), 5)).toEqual(['wave']);
  });

  it("accuracy off a few shots doesn't count", () => {
    expect(bestValues(stats({ shotsFired: MIN_SHOTS_FOR_ACCURACY - 1, accuracy: 1 }), null).accuracy).toBeUndefined();
    const prev = { accuracy: 0.4 };
    expect(beaten(prev, stats({ shotsFired: 3, hits: 3, accuracy: 1 }), null)).not.toContain('accuracy');
  });

  it('keeps the higher of each', () => {
    const merged = mergeBests({ kills: 20, damageDealt: 100 }, stats(), null);
    expect(merged.kills).toBe(20);
    expect(merged.damageDealt).toBe(1200);
  });

  it('formats time', () => {
    expect(fmtTime(75.9)).toBe('1:15');
    expect(fmtTime(5)).toBe('0:05');
  });
});
