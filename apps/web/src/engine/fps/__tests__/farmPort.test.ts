import { describe, expect, it } from 'vitest';
import { isOverhead, slideMove, type CoverBox } from '../FpsSim';
import { initialJumpState, solidBoxesFor, stepJump } from '../jump';
import { structureCover, structureFootprint, toWorld, type StructureSpec } from '../structures';
import { buildFarm } from '../farm';
import { buildPort, CONTAINER } from '../port';
import { CAMPAIGN } from '../campaign';

type Rect = { minX: number; maxX: number; minZ: number; maxZ: number };
const overlap = (a: Rect, b: Rect) => a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;
const rectOf = (c: CoverBox): Rect => ({ minX: c.x - c.w / 2, maxX: c.x + c.w / 2, minZ: c.z - c.d / 2, maxZ: c.z + c.d / 2 });

/** Walk a body through WORLD waypoints with the game's own movement. */
function walkWorld(cover: readonly CoverBox[], path: [number, number][]) {
  const js = initialJumpState();
  let [x, z] = path[0];
  const dt = 1 / 60, speed = 3.4;
  for (const [tx, tz] of path.slice(1)) {
    for (let f = 0; f < 900; f++) {
      const dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
      if (d < 0.05) break;
      const step = Math.min(d, speed * dt);
      [x, z] = slideMove(x, z, x + (dx / d) * step, z + (dz / d) * step, 0.35, solidBoxesFor(js.feetY, cover));
      stepJump(js, dt, x, z, cover, false, true);
    }
  }
  return { x, z, feetY: js.feetY };
}

describe('the farm', () => {
  const farm = buildFarm(22, -64);

  it('has a farmhouse and a barn, clear of each other and of every prop', () => {
    expect(farm.structures.map((s) => s.type).sort()).toEqual(['barn', 'farmhouse']);
    const fps = farm.structures.map((s) => structureFootprint(s, 0.3));
    expect(overlap(fps[0], fps[1])).toBe(false);
    for (const c of farm.cover.filter((b) => b.kind !== 'house')) {
      expect(fps.some((f) => overlap(f, rectOf(c))), `${c.kind} at ${c.x},${c.z}`).toBe(false);
    }
  });

  it('the barn stairs walk you up into the hay loft', () => {
    const barn = farm.structures.find((s) => s.type === 'barn')!;
    const cover = structureCover(barn);
    const L = (x: number, z: number) => toWorld(barn, [x, z]);
    // In the big door, across to the foot of the stair, up it, out onto the loft.
    const end = walkWorld(cover, [L(0, 6.5), L(0, 2), L(-5.9, -1), L(-5.9, -4.3), L(-1, -4.3), L(-0.5, -2.5), L(3, 0.5)]);
    expect(end.feetY).toBeCloseTo(3.4, 2);
    const [px, pz] = L(3, 0.5);
    expect(Math.hypot(end.x - px, end.z - pz)).toBeLessThan(0.2);
  });

  it('the yard fence is low enough to vault and has gates', () => {
    const fence = farm.cover.filter((c) => c.kind === 'fence');
    expect(fence.length).toBeGreaterThanOrEqual(6);
    for (const f of fence) expect(f.h).toBeLessThanOrEqual(1.1);
    // Walk straight through the west gate along the track.
    const t = farm.tracks[0];
    const z = (t.minZ + t.maxZ) / 2;
    const end = walkWorld(farm.cover, [[t.minX + 2, z], [farm.yard.minX + 4, z]]);
    expect(end.x).toBeCloseTo(farm.yard.minX + 4, 1);
  });
});

describe('the port', () => {
  const port = buildPort(100, 184, 40, -80, -20);

  it('lays out blocks of stacked containers with lanes, on the apron', () => {
    expect(port.stacks.length).toBeGreaterThan(100);
    for (const s of port.stacks) {
      expect(s.layers).toBeGreaterThanOrEqual(1);
      expect(s.layers).toBeLessThanOrEqual(3);
      expect(s.x - CONTAINER.l / 2).toBeGreaterThan(port.apron.minX);
      expect(s.x + CONTAINER.l / 2).toBeLessThan(port.quayX);
    }
    // Nothing solid outside a building stands in a building.
    const fps = port.structures.map((s) => structureFootprint(s, 0.2));
    for (const c of port.cover.filter((b) => b.kind !== 'house' && b.kind !== 'pallet')) {
      expect(fps.some((f) => overlap(f, rectOf(c))), `${c.kind} at ${c.x},${c.z}`).toBe(false);
    }
    // …and no two solid things overlap (stairs stand beside the stacks, not in them).
    const solid = port.cover.filter((b) => b.kind !== 'house' && b.kind !== 'cabin' && b.kind !== 'truck');
    for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) {
      const a = rectOf(solid[i]), b = rectOf(solid[j]);
      const shrink = (r: Rect): Rect => ({ minX: r.minX + 0.01, maxX: r.maxX - 0.01, minZ: r.minZ + 0.01, maxZ: r.maxZ - 0.01 });
      if (solid[i].kind === 'stair' && solid[j].kind === 'stair') continue;
      expect(overlap(shrink(a), shrink(b)), `${solid[i].kind}@${solid[i].x},${solid[i].z} vs ${solid[j].kind}@${solid[j].x},${solid[j].z}`).toBe(false);
    }
  });

  it('the steel stairs climb you onto a stack two containers high, where a plate waits', () => {
    const high = port.pickups.filter((p) => (p.y ?? 0) > 5);
    expect(high.length).toBeGreaterThan(0);
    const plate = high[0];
    // Its stair: the flight whose top step sits beside this stack.
    const tops = port.steps.filter((s) => Math.abs(s.h - plate.y!) < 0.01);
    const top = tops.sort((a, b) => Math.hypot(a.x - plate.pos[0], a.z - plate.pos[1]) - Math.hypot(b.x - plate.pos[0], b.z - plate.pos[1]))[0];
    const flight = port.steps.filter((s) => Math.abs(s.x - top.x) < 0.01 && Math.abs(s.z - top.z) < 7);
    const bottom = flight.reduce((a, b) => (b.h < a.h ? b : a));
    const dir = Math.sign(top.z - bottom.z);
    const end = walkWorld(port.cover, [
      [top.x, bottom.z - dir * 1.5], [top.x, bottom.z], [top.x, top.z], [plate.pos[0], plate.pos[1]],
    ]);
    expect(end.feetY).toBeCloseTo(2 * CONTAINER.h, 2);
    expect(Math.hypot(end.x - plate.pos[0], end.z - plate.pos[1])).toBeLessThan(0.2);
  });

  it('the warehouse doors let you in among the racks', () => {
    const wh = port.structures.find((s: StructureSpec) => s.type === 'warehouse')!;
    const L = (x: number, z: number) => toWorld(wh, [x, z]);
    const end = walkWorld(port.cover, [L(-6, 9), L(-6, 3), L(-6, 0.2)]);
    const [px, pz] = L(-6, 0.2);
    expect(Math.hypot(end.x - px, end.z - pz)).toBeLessThan(0.2);
  });
});

describe('road-1 with the farm and the port', () => {
  const road = CAMPAIGN.find((m) => m.id === 'road-1')!;

  it('the map reaches the quay, the road stops at the gate, the sea is east', () => {
    expect(road.port).toBeDefined();
    expect(road.farm).toBeDefined();
    expect(road.bounds!.maxX).toBe(road.port!.quayX);
    expect(road.field!.road!.toX).toBeLessThanOrEqual(road.port!.area.minX + 2);
    expect(road.field!.sea).toBe('east');
  });

  it('no building overlaps another anywhere on the map', () => {
    const fps = road.structures!.map((s) => structureFootprint(s, 0.3));
    for (let i = 0; i < fps.length; i++) for (let j = i + 1; j < fps.length; j++) {
      expect(overlap(fps[i], fps[j]), `${road.structures![i].type} vs ${road.structures![j].type}`).toBe(false);
    }
  });

  it('every plate on the map lies on clear floor at its height', () => {
    for (const p of road.pickups!) {
      const y = p.y ?? 0;
      const hit = road.cover.find((c) => !isOverhead(c) && (c.y0 ?? 0) < y + 1 && c.h > y + 0.3
        && Math.abs(p.pos[0] - c.x) < c.w / 2 + 0.3 && Math.abs(p.pos[1] - c.z) < c.d / 2 + 0.3);
      expect(hit, `plate at ${p.pos} y${y}`).toBeUndefined();
    }
  });
});

import { SurfaceMap, SURFACES } from '../surfaces';
import { STEP_VOICES } from '../../audio/footsteps';

describe('surfaces underfoot', () => {
  const road = CAMPAIGN.find((m) => m.id === 'road-1')!;
  const map = new SurfaceMap({ structures: road.structures, cover: road.cover, town: road.town, farm: road.farm, port: road.port, field: road.field });

  it('knows the ground: grass, the dirt path, the road, the town, the farm, the port', () => {
    expect(map.at(-30, 60)).toBe('grass');
    expect(map.at(0, 42)).toBe('dirt');                     // on the trail
    expect(map.at(-60, -20)).toBe('asphalt');               // the road
    const t = road.town!;
    expect(map.at(0, (t.streets[0].minZ + t.streets[0].maxZ) / 2 + 20)).toBe('cobble');
    const sw = t.sidewalks[0];
    expect(map.at((sw.minX + sw.maxX) / 2, (sw.minZ + sw.maxZ) / 2)).toBe('concrete');
    const f = road.farm!;
    expect(map.at(f.yard.minX + 1, f.yard.maxZ - 1)).toBe('dirt');
    expect(map.at((f.tracks[0].minX + f.tracks[0].maxX) / 2, (f.tracks[0].minZ + f.tracks[0].maxZ) / 2)).toBe('gravel');
    expect(map.at(150, 36)).toBe('concrete');               // the port apron
    expect(map.at(140, -20)).toBe('asphalt');               // its lane
  });

  it('knows the floors: the barn loft is boards, the bathroom tiled, a container top steel', () => {
    const barn = road.structures!.find((s) => s.type === 'barn')!;
    const [lx, lz] = toWorld(barn, [3, 0.5]);
    expect(map.at(lx, lz, 3.4)).toBe('wood');
    expect(map.at(lx, lz, 0)).toBe('concrete');
    const house = road.structures!.find((s) => s.type === 'house')!;
    const [bx, bz] = toWorld(house, [3.5, -2.2]);
    expect(map.at(bx, bz, 0)).toBe('tile');
    const top = road.port!.pickups.find((p) => (p.y ?? 0) > 5)!;
    expect(map.at(top.pos[0], top.pos[1], top.y)).toBe('metal');
  });

  it('every surface has a footstep voice', () => {
    for (const s of SURFACES) expect(STEP_VOICES[s]).toBeDefined();
  });
});
