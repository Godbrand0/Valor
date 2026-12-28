import { describe, expect, it } from 'vitest';
import { FpsSim, type FpsEvent, type FpsInput } from '../FpsSim';

const aim = (dir: [number, number, number], over: Partial<FpsInput> = {}): FpsInput => ({
  firing: true, wantReload: false, origin: [0, 1.6, 0], dir, adsFactor: 1, moving: false, crouched: false, ...over,
});
const fire = (sim: FpsSim, dir: [number, number, number]): FpsEvent[] => {
  sim.step(0.5, aim(dir));          // pull
  const ev = sim.drain();
  sim.step(0.5, aim(dir, { firing: false }));
  sim.drain();
  return ev;
};
const level = () => new FpsSim({ loadout: ['marksman', 'sidearm'], enemies: [], rng: () => 0.5, cover: [] });

describe('free-for-all in the sim', () => {
  it('your round on another player becomes a claim, not damage', () => {
    const sim = level();
    sim.setRival('bob', 0, -10, 0, 0, true);
    const ev = fire(sim, [0, 0, -1]);
    const hit = ev.find((e) => e.kind === 'rivalHit');
    expect(hit).toMatchObject({ kind: 'rivalHit', id: 'bob', part: 'head', pellets: 1, slot: 0 });
    expect(ev.some((e) => e.kind === 'hit')).toBe(false);
  });

  it('a body part lower down, a crouch, and a crate in the way all count', () => {
    const sim = level();
    sim.setRival('bob', 0, -10, 0, 0, true);
    const torso = fire(sim, [0, -0.06, -1]).find((e) => e.kind === 'rivalHit');
    expect(torso && 'part' in torso && torso.part).toBe('torso');

    // Crouched, the head drops out of the line a standing head shot takes.
    sim.setRival('bob', 0, -10, 0, 1, true);
    const crouched = fire(sim, [0, 0.0, -1]).find((e) => e.kind === 'rivalHit');
    expect(crouched).toBeUndefined();

    const walled = new FpsSim({ loadout: ['marksman'], enemies: [], rng: () => 0.5, cover: [{ x: 0, z: -5, w: 4, d: 0.4, h: 3 }] });
    walled.setRival('bob', 0, -10, 0, 0, true);
    expect(fire(walled, [0, 0, -1]).some((e) => e.kind === 'rivalHit')).toBe(false);
  });

  it('someone standing on a container is hit up there, legs included', () => {
    const sim = level();
    sim.setRival('bob', 0, -10, 5.18, 0, true);
    const ev = fire(sim, [0, (5.18 + 0.5 - 1.6) / 10, -1]);
    expect(ev.find((e) => e.kind === 'rivalHit')).toMatchObject({ part: 'leg' });
  });

  it('the server wounds and downs you; a respawn puts your own guns back', () => {
    const sim = level();
    sim.step(0.016, aim([0, 0, -1], { firing: false }));
    sim.applyServerHit(60, 'torso', [5, 1.4, 0]);
    const ev = sim.drain();
    expect(ev.find((e) => e.kind === 'playerHit')).toMatchObject({ damage: 40, hp: 60 });
    sim.replaceGun(0, 'rift_lance');
    expect(sim.gun.id).toBe('rift_lance');
    expect(sim.ammo).toBe(sim.gun.magazine);
    sim.applyServerHit(0, 'head', [5, 1.4, 0]);
    expect(sim.playerAlive).toBe(false);
    expect(sim.drain().some((e) => e.kind === 'playerDown')).toBe(true);

    sim.serverRespawn(['marksman', 'sidearm']);
    expect(sim.playerAlive).toBe(true);
    expect(sim.playerHp).toBe(100);
    expect(sim.loadout).toEqual(['marksman', 'sidearm']);
    expect(sim.gun.id).toBe('marksman');
  });

  it('dead players are not targets', () => {
    const sim = level();
    sim.setRival('bob', 0, -10, 0, 0, false);
    expect(fire(sim, [0, 0, -1]).some((e) => e.kind === 'rivalHit')).toBe(false);
  });
});
