import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FFA_MAX_PLAYERS, FFA_MISSION } from '../ffa';
import { isOverhead } from '../FpsSim';
import { GUN_CATALOG, type GunId } from '../../combat/GunStats';

// The server holds the drop points, health spots and its own gun table (it
// prices every hit). These tests parse its source so the two sides can't drift.
const API = resolve(__dirname, '../../../../../api/src/services');
const mapRs = readFileSync(resolve(API, 'ffa_map.rs'), 'utf8');
const serverRs = readFileSync(resolve(API, 'ffa_server.rs'), 'utf8');

const pairs = (src: string) => [...src.matchAll(/\((-?\d+\.\d+), (-?\d+\.\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
const block = (name: string) => {
  const start = mapRs.indexOf(`pub const ${name}`);
  return mapRs.slice(start, mapRs.indexOf('];', start));
};

const zones = [...block('DROP_ZONES').matchAll(/\("([A-Z ]+)", &\[([^\]]+)\]\)/g)].map((m) => ({ name: m[1], pts: pairs(m[2]) }));
const health = pairs(block('HEALTH_SPOTS'));
const solid = [...FFA_MISSION.walls, ...FFA_MISSION.cover].filter((c) => !isOverhead(c));
const clearOf = (x: number, z: number, r: number) =>
  !solid.some((c) => Math.abs(x - c.x) < c.w / 2 + r && Math.abs(z - c.z) < c.d / 2 + r);

describe('free-for-all map (server side)', () => {
  it('has drop zones all over the map, each with room for a few people', () => {
    expect(zones.length).toBeGreaterThanOrEqual(12);
    for (const z of zones) expect(z.pts.length, z.name).toBeGreaterThanOrEqual(4);
  });

  it('drops everyone on clear ground inside the map', () => {
    const b = FFA_MISSION.bounds!;
    for (const z of zones) for (const [x, zz] of z.pts) {
      expect(x > b.minX + 2 && x < b.maxX - 2 && zz > b.minZ + 2 && zz < b.maxZ - 2, `${z.name} (${x}, ${zz})`).toBe(true);
      expect(clearOf(x, zz, 0.6), `${z.name} (${x}, ${zz}) is inside something`).toBe(true);
    }
  });

  it('lays health on clear ground, spread out', () => {
    expect(health.length).toBeGreaterThanOrEqual(30);
    for (const [x, z] of health) expect(clearOf(x, z, 0.4), `health (${x}, ${z})`).toBe(true);
  });

  it('prices hits with the same guns the client fires', () => {
    const rows = [...block('GUNS').matchAll(/\("([a-z_]+)", (\d+\.\d+), (\d+\.\d+), (\d+\.\d+), (\d+)\)/g)];
    expect(rows.map((r) => r[1]).sort()).toEqual(Object.keys(GUN_CATALOG).sort());
    for (const r of rows) {
      const g = GUN_CATALOG[r[1] as GunId];
      expect([Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5])], r[1]).toEqual([g.damage, g.fireRate, g.range, g.pellets ?? 1]);
    }
  });

  it('keeps a body for every other seat', () => {
    expect(serverRs).toContain(`pub const MAX_PLAYERS: usize = ${FFA_MAX_PLAYERS};`);
  });

  it('is the open map with nobody else on it', () => {
    expect(FFA_MISSION.terrain).toBe('field');
    expect(FFA_MISSION.enemies).toHaveLength(0);
    expect(FFA_MISSION.objectives).toHaveLength(0);
    expect(FFA_MISSION.farm && FFA_MISSION.port && FFA_MISSION.town).toBeTruthy();
  });
});
