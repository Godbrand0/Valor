import { describe, it, expect } from 'vitest';
import { FpsSim, FPS_TUNING, type FpsInput, type Vec3, type CoverBox, type FpsEvent } from '../FpsSim';
import { GRENADE, stepGrenade, throwVelocity, blastDamage, blastFraction, predictThrow, type LiveGrenade } from '../grenade';
import { mulberry32 } from '../endless';

const A = FPS_TUNING.ARMOR;

function input(over: Partial<FpsInput> = {}): FpsInput {
  return {
    firing: false, wantReload: false, origin: [0, 1.6, 0] as Vec3, dir: [0, 0, -1] as Vec3,
    adsFactor: 0, moving: false, crouched: false, ...over,
  };
}
function run(sim: FpsSim, secs: number, inp: FpsInput = input()): FpsEvent[] {
  const evs: FpsEvent[] = [];
  for (let i = 0; i < Math.round(secs * 60); i++) evs.push(...sim.step(1 / 60, inp));
  return evs;
}

describe('armor', () => {
  it('soaks up hits before health, and only what gets past it wounds you', () => {
    const sim = new FpsSim({ enemies: [{ pos: [0, -6] }], respawnEnabled: false, rng: mulberry32(3) });
    sim.armor = A.PLATE; // one plate = half the armor bar
    let firstHitHp = -1;
    for (let i = 0; i < 60 * 30 && sim.playerAlive; i++) {
      for (const e of sim.step(1 / 60, input())) {
        if (e.kind === 'playerHit' && firstHitHp < 0) firstHitHp = sim.armor;
      }
    }
    // Health never dropped while there was armor left to take it.
    expect(firstHitHp).toBe(0);
  });

  it('one plate is half the bar, two fill it, and it never overfills', () => {
    const sim = new FpsSim({ enemies: [], supplies: { plates: 3, grenades: 0 } });
    expect(sim.platesSpare).toBe(3);
    run(sim, 0.05, input({ wantPlate: true }));
    run(sim, A.APPLY_S + 0.1);
    expect(sim.armor).toBe(A.PLATE);
    expect(A.PLATE * 2).toBe(A.MAX);
    run(sim, 0.05, input({ wantPlate: true })); run(sim, A.APPLY_S + 0.1);
    expect(sim.armor).toBe(A.MAX);
    // Full: pressing again does nothing and keeps the spare.
    const ev = run(sim, 0.05, input({ wantPlate: true }));
    expect(ev.some((e) => e.kind === 'plateStart')).toBe(false);
    expect(sim.platesSpare).toBe(1);
  });

  it('carry limits are enforced on what you bring in', () => {
    const sim = new FpsSim({ enemies: [], supplies: { plates: 50, grenades: 50 } });
    expect(sim.platesSpare).toBe(A.CARRY);
    expect(sim.grenades).toBe(FPS_TUNING.GRENADE_CARRY);
  });

  it('free pickups are spent before bought stock, and only stock is reported as used', () => {
    const sim = new FpsSim({ enemies: [], supplies: { plates: 1, grenades: 0 } });
    sim.armor = A.MAX; // so a pickup goes into the pouch
    sim.drops.push({ id: 99, kind: 'plate', x: 0, z: 0, until: 100 });
    run(sim, 0.05);
    expect(sim.platesSpare).toBe(2);
    sim.armor = 0;
    const evs: FpsEvent[] = [];
    evs.push(...run(sim, 0.05, input({ wantPlate: true }))); evs.push(...run(sim, A.APPLY_S + 0.1));
    evs.push(...run(sim, 0.05, input({ wantPlate: true }))); evs.push(...run(sim, A.APPLY_S + 0.1));
    const ons = evs.filter((e): e is Extract<FpsEvent, { kind: 'plateOn' }> => e.kind === 'plateOn');
    expect(ons.map((e) => e.fromStock)).toEqual([false, true]);
  });

  it('killed enemies rarely drop plates and grenades — never on a debug kill', () => {
    let plates = 0, grenades = 0;
    const N = 2000;
    for (let seed = 1; seed <= N; seed++) {
      const sim = new FpsSim({ enemies: [{ pos: [0, -3] }], respawnEnabled: false, rng: mulberry32(seed) });
      // Report a real kill the way a shot / burn / grenade does (through push).
      (sim as unknown as { push: (o: FpsEvent[], e: FpsEvent) => void }).push([], { kind: 'kill', enemyId: sim.getEnemies()[0].id });
      for (const d of sim.drops) d.kind === 'plate' ? plates++ : grenades++;
    }
    expect(plates / N).toBeGreaterThan(A.DROP_PLATE - 0.025);
    expect(plates / N).toBeLessThan(A.DROP_PLATE + 0.025);
    expect(grenades / N).toBeGreaterThan(A.DROP_GRENADE - 0.015);
    expect(grenades / N).toBeLessThan(A.DROP_GRENADE + 0.015);
    const dbg = new FpsSim({ enemies: [{ pos: [0, -3] }], respawnEnabled: false, rng: () => 0 });
    dbg.debugKillAll();
    expect(dbg.drops.length).toBe(0);
  });

  it('never leaves more than MAX_ON_FLOOR drops lying around', () => {
    // rng 0 → every roll succeeds, so every kill would drop both.
    const sim = new FpsSim({ enemies: Array.from({ length: 8 }, (_, i) => ({ pos: [i, -3] as [number, number] })), respawnEnabled: false, rng: () => 0 });
    const push = (sim as unknown as { push: (o: FpsEvent[], e: FpsEvent) => void }).push.bind(sim);
    for (const e of sim.getEnemies()) push([], { kind: 'kill', enemyId: e.id });
    expect(sim.drops.length).toBe(A.MAX_ON_FLOOR);
  });

  it('walking over a drop picks it up', () => {
    const sim = new FpsSim({ enemies: [] });
    sim.drops.push({ id: 1, kind: 'plate', x: 0.5, z: -0.5, until: 100 }, { id: 2, kind: 'grenade', x: 30, z: 0, until: 100 });
    const evs = run(sim, 0.05);
    expect(evs.filter((e) => e.kind === 'pickup').length).toBe(1);
    expect(sim.armor).toBe(A.PLATE);        // straight on: there was room
    expect(sim.drops.map((d) => d.id)).toEqual([2]); // the far one is still there
  });

});

describe('grenades', () => {
  it('arcs, bounces off a wall instead of passing through it, and settles', () => {
    const wall: CoverBox = { x: 0, z: -4, w: 6, d: 0.4, h: 3 };
    const g: LiveGrenade = { id: 1, pos: [0, 1.4, 0], vel: throwVelocity([0, 0, -1]), explodeAt: 99, fromStock: false };
    let peak = 0;
    for (let i = 0; i < 120; i++) { stepGrenade(g, 1 / 60, [wall]); peak = Math.max(peak, g.pos[1]); }
    expect(peak).toBeGreaterThan(1.4);
    expect(g.pos[2]).toBeGreaterThan(wall.z); // still on the near side
    expect(g.pos[1]).toBeLessThan(0.2);       // on the floor
  });

  it('the blast is lethal close in and harmless past its radius', () => {
    expect(blastDamage(0.5)).toBeGreaterThan(FPS_TUNING.DEFAULT_ENEMY_HP);
    expect(blastDamage(GRENADE.RADIUS)).toBe(0);
    expect(blastDamage(2)).toBeGreaterThan(blastDamage(4));
  });

  it('kills a group in the open, spares one behind a wall, and is reported as stock use', () => {
    // A 15°-down throw from the eye bounces and rolls to about 12 m.
    const wall: CoverBox = { x: 3, z: -12, w: 0.6, d: 6, h: 3 };
    const sim = new FpsSim({
      enemies: [{ pos: [-0.9, -12] }, { pos: [0.9, -12.4] }, { pos: [4, -12] }],
      cover: [wall], respawnEnabled: false, rng: mulberry32(1), supplies: { plates: 0, grenades: 1 },
    });
    sim.setAllActive(false); // keep them still and quiet for the test
    const evs = run(sim, 0.05, input({ wantGrenade: true, dir: [0, -0.26, -0.966] as Vec3 }));
    expect(evs.find((e) => e.kind === 'grenadeThrow')).toMatchObject({ fromStock: true });
    const after = run(sim, GRENADE.FUSE + 0.2);
    const boom = after.find((e): e is Extract<FpsEvent, { kind: 'grenadeExplode' }> => e.kind === 'grenadeExplode');
    expect(boom).toBeTruthy();
    const alive = sim.getEnemies().map((e) => e.alive);
    expect(alive[2]).toBe(true); // behind the wall
    expect(alive.slice(0, 2).filter((a) => !a).length).toBeGreaterThanOrEqual(1);
    expect(sim.grenades).toBe(0);
  });

  it('standing on your own grenade hurts you (through your armor first)', () => {
    const sim = new FpsSim({ enemies: [], supplies: { plates: 0, grenades: 1 } });
    sim.armor = A.PLATE;
    run(sim, 0.05, input({ wantGrenade: true, dir: [0, -1, 0] as Vec3 }));
    run(sim, GRENADE.FUSE + 0.2);
    expect(sim.armor).toBeLessThan(A.PLATE);
    expect(sim.playerAlive).toBe(true); // half damage to yourself: it hurts, it shouldn't one-shot you
  });

  it('the aim arc ends exactly where the thrown grenade goes off', () => {
    const wall: CoverBox = { x: 0, z: -7, w: 6, d: 0.6, h: 3 };
    const eye: Vec3 = [0, 1.6, 0];
    const dir: Vec3 = [0.2, 0.1, -0.97];
    const n = Math.hypot(...dir); const d: Vec3 = [dir[0] / n, dir[1] / n, dir[2] / n];
    const { end, points } = predictThrow(eye, d, [wall], 1 / 60);
    expect(points.length).toBeGreaterThan(10);
    const sim = new FpsSim({ enemies: [], cover: [wall], supplies: { plates: 0, grenades: 1 } });
    run(sim, 1 / 60, input({ wantGrenade: true, origin: eye, dir: d }));
    let last: Vec3 = [0, 0, 0];
    for (let i = 0; i < 300; i++) {
      const live = sim.liveGrenades[0];
      if (live) last = [live.pos[0], live.pos[1], live.pos[2]];
      const evs = sim.step(1 / 60, input());
      if (evs.some((e) => e.kind === 'grenadeExplode')) break;
    }
    // Same flight, same bounces off the wall: the ring is where the bang lands.
    expect(Math.hypot(end[0] - last[0], end[2] - last[2])).toBeLessThan(0.35);
    expect(end[2]).toBeGreaterThan(-7); // bounced back off the wall, not through it
  });

  it('takes more than half of anyone\'s health inside ~4 m, and kills up close', () => {
    expect(blastFraction(1)).toBe(1);
    expect(blastFraction(3)).toBeGreaterThan(0.5);
    expect(blastFraction(4.2)).toBeGreaterThan(0.5);
    expect(blastFraction(GRENADE.RADIUS)).toBe(0);
    // Tough campaign enemies (scaled health) are hit just as hard, as a share.
    const sim = new FpsSim({ enemies: [{ pos: [0, -3], hp: 260 }], respawnEnabled: false, rng: mulberry32(2) });
    sim.setAllActive(false);
    const e = sim.getEnemies()[0];
    const before = e.hp;
    dropLiveGrenade(sim, [1.5, GRENADE.R, -3]); // 1.5 m away, about to go off
    run(sim, 0.2, input({ origin: [0, 1.6, 30] }));  // you, well clear
    expect(before - Math.max(0, e.hp)).toBeGreaterThan(before / 2);
  });

  it('your own grenade at your feet takes more than half your health', () => {
    const sim = new FpsSim({ enemies: [], supplies: { plates: 0, grenades: 1 } });
    run(sim, 0.05, input({ wantGrenade: true, dir: [0, -1, 0] as Vec3 }));
    run(sim, GRENADE.FUSE + 0.2);
    expect(sim.playerHp).toBeLessThan(FPS_TUNING.PLAYER_HP / 2);
  });

  it('a boss loses only a slice of its bar to one grenade', () => {
    const sim = new FpsSim({ enemies: [{ pos: [0, -3], hp: 600, boss: true }], respawnEnabled: false, rng: mulberry32(2) });
    sim.setAllActive(false);
    const b = sim.getEnemies()[0];
    dropLiveGrenade(sim, [0.5, GRENADE.R, -3]);
    run(sim, 0.2, input({ origin: [0, 1.6, 30] }));
    expect(b.alive).toBe(true);
    expect(b.hp).toBeGreaterThanOrEqual(600 * (1 - GRENADE.BOSS_MULT) - 1);
    expect(b.hp).toBeLessThan(600);
  });
});

/** A grenade already resting at `pos` with its fuse nearly out (no throw, no wake-up from standing close). */
function dropLiveGrenade(sim: FpsSim, pos: Vec3): void {
  sim.liveGrenades.push({ id: 9999, pos: [...pos] as Vec3, vel: [0, 0, 0], explodeAt: sim.time + 0.05, fromStock: false });
}
