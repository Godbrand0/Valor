import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  getBroadleaves, getPines, getBushes, getBoulders, getPebbles, getLogs, getBarriers, getSedans, getTrucks,
  fieldPlacements, type PropModel,
} from '..';
import { CAMPAIGN } from '../../../fps/campaign';

const bbox = (m: PropModel) => {
  const b = new THREE.Box3();
  for (const p of m.parts) { p.geometry.computeBoundingBox(); b.union(p.geometry.boundingBox!); }
  return b;
};

describe('scenery props', () => {
  const all = { broadleaves: getBroadleaves(), pines: getPines(), bushes: getBushes(), boulders: getBoulders(), pebbles: getPebbles(), logs: getLogs(), barriers: getBarriers(), sedans: getSedans(), trucks: getTrucks() };

  it('every part is clean, coloured geometry', () => {
    for (const [kind, models] of Object.entries(all)) for (const m of models) for (const p of m.parts) {
      const pos = p.geometry.attributes.position.array as Float32Array;
      expect(pos.length, `${kind} ${m.name}`).toBeGreaterThan(0);
      expect(pos.every(Number.isFinite), `${m.name} has NaN vertices`).toBe(true);
      expect(p.geometry.attributes.color, `${m.name} colour`).toBeDefined();
      expect(p.geometry.attributes.color.count).toBe(p.geometry.attributes.position.count);
    }
  });

  it('a boulder fills its unit box, foot just under the ground', () => {
    for (const m of [...all.boulders, ...all.pebbles]) {
      const b = bbox(m);
      expect(b.max.y).toBeCloseTo(1, 1);
      expect(b.min.y).toBeLessThan(0);
      expect(b.max.x - b.min.x).toBeCloseTo(1, 1);
      expect(b.max.z - b.min.z).toBeCloseTo(1, 1);
    }
  });

  it('trees keep their crowns over head height', () => {
    for (const m of [...all.broadleaves, ...all.pines]) {
      const b = bbox(m);
      expect(b.max.y, m.name).toBeGreaterThan(5);
      expect(b.max.y, m.name).toBeLessThan(11);
    }
  });

  it('a sedan sits on its collision boxes (4.4 × 1.9 body, cabin to 1.45 m)', () => {
    for (const m of all.sedans) {
      const b = bbox(m);
      expect(b.max.y, m.name).toBeLessThan(1.5);
      expect(b.max.x - b.min.x, m.name).toBeLessThan(4.7);
      expect(b.min.y, m.name).toBeGreaterThanOrEqual(-0.01);
    }
  });

  it('the truck stays inside its 6.2 × 2.4 × 2.6 m boxes (mirrors aside)', () => {
    const b = bbox(all.trucks[0]);
    expect(b.max.y).toBeLessThan(2.7);
    expect(b.max.x - b.min.x).toBeLessThan(6.6);
  });

  it('a log lies on the ground along +X at its real size', () => {
    for (const m of all.logs) {
      const b = bbox(m);
      expect(b.min.y).toBeGreaterThan(-0.08);
      expect(b.max.x - b.min.x).toBeGreaterThan(3.3);
      expect(b.max.x - b.min.x).toBeLessThan(4.2);
      expect(b.max.y).toBeLessThan(0.9);
    }
  });

  it('places a prop on every visible cover box of the open-road map', () => {
    const road = CAMPAIGN.find((m) => m.id === 'road-1')!;
    const counts = { broadleaves: all.broadleaves.length, pines: all.pines.length, bushes: all.bushes.length, boulders: all.boulders.length, pebbles: all.pebbles.length, logs: all.logs.length };
    const p = fieldPlacements(road.cover, road.bounds!, road.field!.path, road.field!.road, counts, 'full');
    // (cabins are drawn by their car, houses by <House>, street furniture by TownScenery,
    // the farm's and the port's own things by FarmScenery / PortScenery)
    const MINE = new Set(['tree', 'rock', 'log', 'car', 'truck', 'barrier', 'planter']);
    const solid = road.cover.filter((c) => c.kind && MINE.has(c.kind)).length;
    const placed = p.broadleaves.length + p.pines.length + p.boulders.length + p.logs.length + p.sedans.length + p.trucks.length + p.barriers.length;
    expect(placed).toBe(solid + 1); // + the barrier at the road's west end (its east end is the port gate)
    expect(p.bushes.length).toBeGreaterThan(100);
    // Deterministic: the same map every load.
    const again = fieldPlacements(road.cover, road.bounds!, road.field!.path, road.field!.road, counts, 'full');
    expect(again.bushes.map((b) => b.matrix.elements[12])).toEqual(p.bushes.map((b) => b.matrix.elements[12]));
    // Lighter tiers strew less, the lowest none.
    const light = fieldPlacements(road.cover, road.bounds!, road.field!.path, road.field!.road, counts, 'light');
    expect(light.bushes.length).toBeLessThan(p.bushes.length);
    expect(fieldPlacements(road.cover, road.bounds!, road.field!.path, road.field!.road, counts, 'minimal').bushes).toHaveLength(0);
  });
});
