import { describe, expect, it } from 'vitest';
import { FpsSim, type Vec3 } from '../FpsSim';
import { HOUSE_1BR, structureCover, structurePickups, structureFootprint, toWorld, wallPieces, type StructureSpec } from '../structures';
import { CAMPAIGN } from '../campaign';

const input = (origin: Vec3, dir: Vec3 = [0, 0, -1], firing = false) => ({ firing, wantReload: false, origin, dir, adsFactor: 0, moving: false, crouched: false });
const inside = (x: number, z: number, boxes: { x: number; z: number; w: number; d: number }[], r = 0) =>
  boxes.some((b) => Math.abs(x - b.x) < b.w / 2 + r && Math.abs(z - b.z) < b.d / 2 + r);

describe('walk-in house', () => {
  it('has three rooms, one open doorway out, two windows', () => {
    expect(HOUSE_1BR.rooms.map((r) => r.name)).toEqual(['parlor', 'bedroom', 'bathroom']);
    const pieces = wallPieces(HOUSE_1BR);
    expect(pieces.filter((p) => p.kind === 'window')).toHaveLength(2);
    const outsideDoors = pieces.filter((p) => p.kind === 'door' && (Math.abs(Math.abs(p.cz) - 4) < 0.01 || Math.abs(Math.abs(p.cx) - 5) < 0.01));
    expect(outsideDoors).toHaveLength(1);
  });

  for (const rot of [0, 1, 2, 3] as const) {
    it(`turned ${rot * 90}°: doorway open, windows only sill-high, plates on clear floor`, () => {
      const spec: StructureSpec = { type: 'house', x: 10, z: -20, rot };
      const cover = structureCover(spec);
      // The doorway and every room's middle are free floor (a player fits).
      const door = toWorld(spec, [-1.2, 4]);
      expect(inside(door[0], door[1], cover, 0.35)).toBe(false);
      for (const rm of HOUSE_1BR.rooms) {
        const c = toWorld(spec, [(rm.min[0] + rm.max[0]) / 2, (rm.min[1] + rm.max[1]) / 2]);
        expect(inside(c[0], c[1], cover, 0.35), rm.name).toBe(false);
      }
      for (const p of structurePickups(spec)) expect(inside(p.pos[0], p.pos[1], cover, 0.3)).toBe(false);
      // Windows are low boxes; everything else is full height.
      expect(cover.filter((c) => c.h < 1)).toHaveLength(2);
      // Inside the footprint.
      const f = structureFootprint(spec, 0.2);
      for (const c of cover) expect(c.x >= f.minX && c.x <= f.maxX && c.z >= f.minZ && c.z <= f.maxZ).toBe(true);
    });
  }

  it('the walls stop a round; the window lets one through', () => {
    const spec: StructureSpec = { type: 'house', x: 0, z: 0, rot: 0 };
    const cover = structureCover(spec);
    const shoot = (fromX: number) => {
      // From outside the front wall, at chest height, at an enemy in the parlor.
      const s = new FpsSim({ gunId: 'marksman', enemies: [{ pos: [fromX, 2], hp: 999 }], cover, respawnEnabled: false, rng: () => 0 });
      s.setAllActive(false);
      const e = s.getEnemies()[0];
      s.step(1 / 60, input([fromX, 1.5, 9], [0, 0, e.z - 9]));
      s.step(1 / 60, input([fromX, 1.5, 9], [0, -0.05, -1], true));
      return e.hp < e.maxHp;
    };
    expect(shoot(2.6), 'through the window').toBe(true);
    expect(shoot(-3.8), 'into the wall').toBe(false);
  });

  it('plates lie in the house, get picked up, and come back on a restart', () => {
    const spec: StructureSpec = { type: 'house', x: 0, z: 0, rot: 0 };
    const pickups = structurePickups(spec);
    const s = new FpsSim({ gunId: 'marksman', enemies: [{ pos: [40, 40] }], cover: structureCover(spec), pickups, respawnEnabled: false, rng: () => 0 });
    s.setAllActive(false);
    expect(s.drops.filter((d) => d.placed)).toHaveLength(3);
    const [px, pz] = pickups[0].pos;
    s.step(1 / 60, input([px, 1.6, pz]));
    expect(s.armor).toBeGreaterThan(0);
    expect(s.drops.filter((d) => d.placed)).toHaveLength(2);
    s.resetEncounter();
    expect(s.drops.filter((d) => d.placed)).toHaveLength(3);
  });

  it('stands in the open-road map, clear of rocks and trees, with its plates', () => {
    const road = CAMPAIGN.find((m) => m.id === 'road-1')!;
    expect(road.structures![0]).toEqual({ type: 'house', x: -42, z: 5, rot: 1 });
    expect(road.pickups!.length).toBeGreaterThan(3);
    const f = structureFootprint(road.structures![0], 1);
    const intruders = road.cover.filter((c) => c.kind !== 'house' && c.x > f.minX && c.x < f.maxX && c.z > f.minZ && c.z < f.maxZ);
    expect(intruders).toEqual([]);
  });
});

import { slideMove } from '../FpsSim';
import { initialJumpState, solidBoxesFor, stepJump } from '../jump';
import { APARTMENT, HOUSE_2STOREY, ceilingOver, stairSteps } from '../structures';

/** Walk a body along a list of local waypoints with the game's own movement:
 *  slideMove against what's solid at the feet, then stepJump for height. */
function walk(spec: StructureSpec, cover: ReturnType<typeof structureCover>, path: [number, number][]) {
  const js = initialJumpState();
  let [x, z] = toWorld(spec, path[0]);
  const dt = 1 / 60, speed = 3.4;
  for (const wp of path.slice(1)) {
    const [tx, tz] = toWorld(spec, wp);
    for (let f = 0; f < 600; f++) {
      const dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
      if (d < 0.05) break;
      const step = Math.min(d, speed * dt);
      [x, z] = slideMove(x, z, x + (dx / d) * step, z + (dz / d) * step, 0.35, solidBoxesFor(js.feetY, cover)); // the player's radius
      stepJump(js, dt, x, z, cover, false, true);
    }
  }
  return { x, z, feetY: js.feetY };
}

describe('upstairs', () => {
  for (const rot of [0, 1, 2, 3] as const) {
    it(`two-storey (turned ${rot * 90}°): the stairs walk you up to the bedrooms`, () => {
      const spec: StructureSpec = { type: 'twostorey', x: 5, z: -7, rot };
      const cover = structureCover(spec);
      // In the front door, through to the kitchen, onto the bottom step, up, along the landing, into a bedroom.
      const end = walk(spec, cover, [[-2, 5.5], [-2, 2], [-0.2, -1.5], [-3.8, -3.35], [0.7, -3.3], [0.7, -1.5], [-2, 1]]);
      const [ex, ez] = toWorld(spec, [-2, 1]);
      // …and across the landing into the other bedroom.
      const end2 = walk(spec, cover, [[-2, 5.5], [-2, 2], [-0.2, -1.5], [-3.8, -3.35], [2.9, -3.3], [2.9, -1.5], [3, 1.5]]);
      expect(end2.feetY).toBeCloseTo(3.0, 2);
      expect(Math.hypot(end2.x - toWorld(spec, [3, 1.5])[0], end2.z - toWorld(spec, [3, 1.5])[1])).toBeLessThan(0.2);
      expect(Math.hypot(end.x - ex, end.z - ez)).toBeLessThan(0.2);
      expect(end.feetY).toBeCloseTo(3.0, 2);
      // A body downstairs walks under the upstairs floor unhindered.
      const down = walk(spec, cover, [[-2, 5.5], [-2, 2], [2.5, 2]]);
      expect(down.feetY).toBe(0);
      const [dx, dz] = toWorld(spec, [2.5, 2]);
      expect(Math.hypot(down.x - dx, down.z - dz)).toBeLessThan(0.2);
    });
  }

  it('flats: up the switchback, both flights, to the top storey', () => {
    const spec: StructureSpec = { type: 'apartment', x: 0, z: 0, rot: 0 };
    const cover = structureCover(spec);
    const end = walk(spec, cover, [[-5.7, 6.5], [-6.3, 4.4], [-6.3, -0.6], [-6.3, -4.3], [-5.1, -4.3], [-5.1, 0.6], [-5.1, 2.5], [-3.6, 2.5], [2, 2.5]]);
    expect(end.feetY).toBeCloseTo(6.0, 2);
    expect(Math.hypot(end.x - 2, end.z - 2.5)).toBeLessThan(0.2);
  });

  it('each stair step is a walkable rise, and plates upstairs lie on their floor', () => {
    for (const plan of [HOUSE_2STOREY, APARTMENT]) for (const st of plan.stairs!) {
      const { rise, n } = stairSteps(plan, st);
      expect(rise).toBeLessThanOrEqual(0.3);
      expect(n * rise).toBeCloseTo(plan.height + 0.2, 5);
    }
    const ups = structurePickups({ type: 'apartment', x: 0, z: 0, rot: 0 });
    expect(ups.map((p) => p.y ?? 0)).toEqual([0, 3, 6]);
  });

  it('the camera ceiling follows the storey you are on, and is null outside', () => {
    const spec: StructureSpec = { type: 'twostorey', x: 0, z: 0, rot: 0 };
    expect(ceilingOver([spec], 0, 2, 1.6)).toBeCloseTo(2.8);
    expect(ceilingOver([spec], 0, 2, 4.6)).toBeCloseTo(5.8);
    expect(ceilingOver([spec], 0, 9, 1.6)).toBeNull();
  });
});

import { buildTown } from '../town';
import { isOverhead } from '../FpsSim';
import { CoverGrid } from '../coverGrid';

describe('the town', () => {
  const town = buildTown(-146, 84);
  const overlap = (a: { minX: number; maxX: number; minZ: number; maxZ: number }, b: typeof a) =>
    a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;

  it('has every kind of building, none overlapping each other or a street', () => {
    const types = new Set(town.structures.map((s) => s.type.replace(/_b$/, '')));
    expect([...types].sort()).toEqual(['apartment', 'house', 'shop', 'twostorey']);
    const fps = town.structures.map((s) => structureFootprint(s, 0.5));
    for (let i = 0; i < fps.length; i++) {
      for (let j = i + 1; j < fps.length; j++) expect(overlap(fps[i], fps[j]), `${i} vs ${j}`).toBe(false);
      for (const st of [...town.streets, ...town.sidewalks]) expect(overlap(structureFootprint(town.structures[i]), st), `building ${i} on a street`).toBe(false);
    }
  });

  it('parks cars and puts furniture only outside buildings, and every plate on clear floor', () => {
    const fps = town.structures.map((s) => structureFootprint(s, 0.2));
    for (const c of town.cover.filter((b) => b.kind !== 'house')) {
      const r = { minX: c.x - c.w / 2, maxX: c.x + c.w / 2, minZ: c.z - c.d / 2, maxZ: c.z + c.d / 2 };
      expect(fps.some((f) => overlap(f, r)), `${c.kind} at ${c.x},${c.z}`).toBe(false);
    }
    expect(town.cover.filter((c) => c.kind === 'car').length).toBeGreaterThan(30);
    // A plate isn't inside anything solid at its own floor height.
    for (const p of town.pickups) {
      const y = p.y ?? 0;
      const hit = town.cover.find((c) => (c.y0 ?? 0) < y + 1 && c.h > y + 0.3
        && Math.abs(p.pos[0] - c.x) < c.w / 2 + 0.3 && Math.abs(p.pos[1] - c.z) < c.d / 2 + 0.3);
      expect(hit, `plate at ${p.pos} y${y}`).toBeUndefined();
    }
    expect(town.pickups.some((p) => (p.y ?? 0) > 0)).toBe(true);
  });

  it('the road-1 map reaches north into it; its squads stand clear', () => {
    const road = CAMPAIGN.find((m) => m.id === 'road-1')!;
    expect(road.bounds!.minZ).toBeLessThan(town.area.minZ);
    for (const e of road.enemies) {
      const inBox = road.cover.find((c) => !isOverhead(c) && Math.abs(e.pos[0] - c.x) < c.w / 2 + 0.3 && Math.abs(e.pos[1] - c.z) < c.d / 2 + 0.3);
      expect(inBox, `enemy at ${e.pos}`).toBeUndefined();
    }
    // Cars out on the grass, not just the road.
    const fieldCars = road.cover.filter((c) => c.kind === 'car' && c.z > -140 && Math.abs(c.z - -20) > 6);
    expect(fieldCars.length).toBeGreaterThan(10);
  });

  it('the cover grid finds exactly what a brute-force search finds', () => {
    const road = CAMPAIGN.find((m) => m.id === 'road-1')!;
    const g = new CoverGrid().sync(road.cover);
    let seed = 5;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 300; i++) {
      const x0 = -90 + rnd() * 180, z0 = -250 + rnd() * 340, x1 = x0 + (rnd() - 0.5) * 120, z1 = z0 + (rnd() - 0.5) * 120;
      const near = new Set(g.segment(x0, z0, x1, z1));
      // Every box the segment really passes within 0.9 m of is in the result.
      for (const c of road.cover) {
        const steps = 200;
        let touches = false;
        for (let k = 0; k <= steps && !touches; k++) {
          const x = x0 + ((x1 - x0) * k) / steps, z = z0 + ((z1 - z0) * k) / steps;
          touches = Math.abs(x - c.x) < c.w / 2 + 0.9 && Math.abs(z - c.z) < c.d / 2 + 0.9;
        }
        if (touches) expect(near.has(c)).toBe(true);
      }
    }
  });
});
