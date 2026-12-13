import { describe, it, expect } from 'vitest';
import { FpsSim, FPS_TUNING, type FpsInput, type Vec3, type CoverBox } from '../FpsSim';
import { mulberry32 } from '../endless';

const E = FPS_TUNING.ENEMY;
function input(over: Partial<FpsInput> = {}): FpsInput {
  return { firing: false, wantReload: false, origin: [0, 1.6, 0] as Vec3, dir: [0, 0, -1] as Vec3, adsFactor: 1, moving: false, crouched: false, ...over };
}
const run = (s: FpsSim, secs: number, inp = input()) => { for (let i = 0; i < Math.round(secs * 60); i++) s.step(1 / 60, inp); };
const active = (s: FpsSim, room: number) => s.getEnemies().some((e) => e.room === room && e.active);

describe('enemy senses', () => {
  it('a dormant enemy that is shot wakes its whole squad', () => {
    const s = new FpsSim({ gunId: 'marksman', enemies: [{ pos: [0, -12], room: 1 }, { pos: [6, -14], room: 1 }], respawnEnabled: false, rng: () => 0 });
    s.setAllActive(false);
    const e = s.getEnemies()[0];
    s.step(1 / 60, input({ firing: true, dir: [0, (1.2 - 1.6) / 12, -1] as Vec3 }));
    expect(e.hp).toBeLessThan(e.maxHp);
    expect(s.getEnemies().every((x) => x.active)).toBe(true);
  });

  it('gunfire in view wakes a squad within HEAR_R, not one far beyond it', () => {
    const near = new FpsSim({ gunId: 'sidearm', enemies: [{ pos: [8, -18], room: 1 }], respawnEnabled: false, rng: mulberry32(1) });
    near.setAllActive(false);
    near.step(1 / 60, input({ firing: true, dir: [1, 0, 0] as Vec3 })); // firing away from them
    expect(active(near, 1)).toBe(true);
    const far = new FpsSim({ gunId: 'sidearm', enemies: [{ pos: [0, -(E.HEAR_R + 16)], room: 1 }], respawnEnabled: false, rng: mulberry32(1) });
    far.setAllActive(false);
    far.step(1 / 60, input({ firing: true, dir: [1, 0, 0] as Vec3 }));
    expect(active(far, 1)).toBe(false);
  });

  it('gunfire behind a wall is only heard up close', () => {
    const wall: CoverBox = { x: 0, z: -5, w: 30, d: 0.6, h: 3.4 };
    const s = new FpsSim({ gunId: 'sidearm', enemies: [{ pos: [0, -12], room: 1 }], cover: [wall], respawnEnabled: false, rng: mulberry32(1) });
    s.setAllActive(false);
    s.step(1 / 60, input({ firing: true, dir: [1, 0, 0] as Vec3 }));
    expect(active(s, 1)).toBe(false);
  });

  it('seeing you wakes a squad only where sight alerts are on (open country)', () => {
    const mk = (alertBySight: boolean) => {
      const s = new FpsSim({ gunId: 'sidearm', enemies: [{ pos: [0, -(E.SIGHT_R - 3)], room: 1 }], respawnEnabled: false, rng: mulberry32(2), alertBySight });
      s.setAllActive(false);
      run(s, 0.5);
      return active(s, 1);
    };
    expect(mk(false)).toBe(false);
    expect(mk(true)).toBe(true);
  });
});

describe('enemies use cover', () => {
  it('a shot enemy breaks for the side of a rock away from you', () => {
    // A rock just to its right; the player at the origin, the enemy 12 m out.
    const rock: CoverBox = { x: 2.5, z: -11, w: 2, d: 1.6, h: 1.4 };
    let protectedRuns = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const s = new FpsSim({ gunId: 'marksman', enemies: [{ pos: [0, -12], hp: 400 }], cover: [rock], respawnEnabled: false, rng: mulberry32(seed) });
      s.setAllActive(true);
      const e = s.getEnemies()[0];
      // Hit it once (aim at the chest), then let it react.
      s.step(1 / 60, input({ firing: true, dir: [e.x, 1.1 - 1.6, e.z] as Vec3 }));
      run(s, 3);
      const behind = (s as unknown as { protectedFrom: (x: number, z: number, tx: number, tz: number) => boolean }).protectedFrom(e.x, e.z, 0, 0);
      if (behind) protectedRuns++;
    }
    expect(protectedRuns).toBeGreaterThanOrEqual(5);
  });
});

describe('open-country cover matches what you see', () => {
  it('a round over a car bonnet reaches the enemy behind it; one into the cabin is stopped', async () => {
    const { CAMPAIGN } = await import('../campaign');
    const road = CAMPAIGN.find((m) => m.id === 'road-1')!;
    const boxes = [...road.walls, ...road.cover];
    const shoot = (px: number, aimY: number) => {
      // The car at (-8, -21.6); an enemy behind it, the player on the near side.
      const s = new FpsSim({ gunId: 'marksman', enemies: [{ pos: [px, -23.6], hp: 999 }], cover: boxes, respawnEnabled: false, rng: () => 0, bounds: road.bounds });
      s.setAllActive(false); // stays put
      const e = s.getEnemies()[0];
      const from: Vec3 = [px, 1.6, -14];
      const dir: Vec3 = [0, aimY - 1.6, e.z - from[2]];
      s.step(1 / 60, { ...input({ firing: true, origin: from, dir }) });
      return e.hp < e.maxHp;
    };
    // Aimed low at the crouched body: the round crosses the bonnet at ~1.1-1.2 m,
    // under the old single box's 1.45 m roof and over the real 1.0 m bonnet.
    expect(shoot(-9.9, 1.0), 'over the bonnet, beside the cabin').toBe(true);
    expect(shoot(-8, 1.1), 'straight into the cabin').toBe(false);
  });
});
