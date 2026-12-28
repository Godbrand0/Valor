/**
 * Where an open-country map's props go. Pure data in, placements out: the solid props
 * stand on the mission's cover boxes (those are the colliders), and the decoration
 * (bushes, pebbles) is strewn deterministically around them and over the open ground.
 * Nothing here knows how big the map is: hand it a bigger cover list and bounds and it
 * fills them the same way.
 */
import * as THREE from 'three';
import type { CoverBox } from '../../fps';
import { rng, smooth } from './kit';
import type { PropPlacement } from './PropSet';
import { CAR_PAINT, TRUCK_PAINT } from './vehicles';
import { LOG_D, LOG_LEN } from './logs';

export type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number };
export type Road = { z: number; width: number; toX?: number };

export function distToPath(x: number, z: number, path: readonly [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const [ax, az] = path[i], [bx, bz] = path[i + 1];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)));
  }
  return best;
}

/** A stable 0..1 hash of a spot, so a prop's look never changes between loads. */
function spotHash(x: number, z: number, salt = 0): number {
  const h = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453;
  return h - Math.floor(h);
}

const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function mat(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromAxisAngle(_up, yaw), _s.set(sx, sy, sz));
}

export interface FieldProps {
  broadleaves: PropPlacement[];
  pines: PropPlacement[];
  bushes: PropPlacement[];
  boulders: PropPlacement[];
  pebbles: PropPlacement[];
  logs: PropPlacement[];
  sedans: PropPlacement[];
  trucks: PropPlacement[];
  barriers: PropPlacement[];
}

/** How many variants each prop kind has (see the get* builders). */
export interface VariantCounts { broadleaves: number; pines: number; bushes: number; boulders: number; pebbles: number; logs: number }

export function fieldPlacements(
  cover: readonly CoverBox[], bounds: Bounds, path: readonly [number, number][], road: Road | undefined,
  counts: VariantCounts, density: 'full' | 'light' | 'minimal',
  /** Ground to leave bare (the inside of a house). */
  clearings: readonly Bounds[] = [],
): FieldProps {
  const out: FieldProps = { broadleaves: [], pines: [], bushes: [], boulders: [], pebbles: [], logs: [], sedans: [], trucks: [], barriers: [] };
  const pick = (n: number, h: number) => Math.min(n - 1, Math.floor(h * n));
  const tint = (h: number, spread: number, g = 1) => new THREE.Color(1 + (h - 0.5) * spread, g * (1 + (h - 0.5) * spread * 0.6), 1 + (h - 0.5) * spread * 0.4);
  const onRoad = (z: number, margin: number, x = -Infinity) => !!road && Math.abs(z - road.z) < road.width / 2 + margin && x < (road.toX ?? Infinity) + margin;
  const blocked = (x: number, z: number, margin: number) =>
    cover.some((c) => Math.abs(x - c.x) < c.w / 2 + margin && Math.abs(z - c.z) < c.d / 2 + margin);
  const inside = (x: number, z: number) => x > bounds.minX + 1 && x < bounds.maxX - 1 && z > bounds.minZ + 1 && z < bounds.maxZ - 1;
  const cleared = (x: number, z: number) => clearings.some((c) => x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ);
  const decorFree = (x: number, z: number, margin: number) => inside(x, z) && !cleared(x, z) && !onRoad(z, 1, x) && distToPath(x, z, path) > 1.6 && !blocked(x, z, margin);
  const bushKeep = density === 'full' ? 1 : density === 'light' ? 0.45 : 0;
  const pebbleKeep = density === 'full' ? 1 : density === 'light' ? 0.5 : 0;
  const r = rng(4242);

  const addBush = (x: number, z: number, k: number) => {
    if (r() > bushKeep || !decorFree(x, z, 0.5)) return;
    const h = spotHash(x, z, 3);
    out.bushes.push({ variant: pick(counts.bushes, h), matrix: mat(x, 0, z, h * 6.283, k, k * (0.8 + h * 0.4), k), color: tint(spotHash(x, z, 4), 0.25) });
  };
  const addPebble = (x: number, z: number, k: number) => {
    if (r() > pebbleKeep || !decorFree(x, z, 0.1)) return;
    const h = spotHash(x, z, 5);
    out.pebbles.push({ variant: pick(counts.pebbles, h), matrix: mat(x, 0, z, h * 6.283, k * (0.8 + h * 0.5), k * (0.5 + h * 0.4), k), color: tint(spotHash(x, z, 6), 0.15) });
  };

  for (const c of cover) {
    const h = spotHash(c.x, c.z), h2 = spotHash(c.x, c.z, 1);
    switch (c.kind) {
      case 'tree': {
        // More pines the further north (−z) you go: the woods past the road.
        const pineOdds = 0.22 + smooth(-30, -90, c.z) * 0.6;
        const k = 0.88 + h2 * 0.3;
        const p: PropPlacement = { variant: 0, matrix: mat(c.x, 0, c.z, h * 6.283, k, k * (0.92 + spotHash(c.x, c.z, 7) * 0.2), k), color: tint(spotHash(c.x, c.z, 2), 0.22) };
        if (h < pineOdds) out.pines.push({ ...p, variant: pick(counts.pines, h2) });
        else out.broadleaves.push({ ...p, variant: pick(counts.broadleaves, h2) });
        for (let i = 0; i < 2; i++) { const a = r() * 6.283, d = 1.2 + r() * 1.1; addBush(c.x + Math.cos(a) * d, c.z + Math.sin(a) * d, 0.7 + r() * 0.5); }
        break;
      }
      case 'rock': {
        // The unit boulder fills its box; scaled a little past the box so the box's
        // square corners sit inside the stone (a shot at its edge hits rock, not air).
        const yaw = (h - 0.5) * 0.6 + (h2 < 0.5 ? 0 : Math.PI);
        out.boulders.push({ variant: pick(counts.boulders, h2), matrix: mat(c.x, 0, c.z, yaw, c.w * 1.2, c.h, c.d * 1.2), color: tint(spotHash(c.x, c.z, 2), 0.14) });
        const n = 2 + Math.floor(r() * 3);
        for (let i = 0; i < n; i++) {
          const a = r() * 6.283, d = Math.max(c.w, c.d) * 0.55 + 0.2 + r() * 0.7;
          addPebble(c.x + Math.cos(a) * d, c.z + Math.sin(a) * d, 0.15 + r() * 0.22);
        }
        if (r() < 0.45) { const a = r() * 6.283, d = Math.max(c.w, c.d) * 0.6 + 0.7; addBush(c.x + Math.cos(a) * d, c.z + Math.sin(a) * d, 0.6 + r() * 0.4); }
        break;
      }
      case 'log': {
        const alongX = c.w >= c.d, len = alongX ? c.w : c.d;
        const yaw = (alongX ? 0 : Math.PI / 2) + (h < 0.5 ? 0 : Math.PI) + (h2 - 0.5) * 0.12;
        out.logs.push({ variant: pick(counts.logs, h2), matrix: mat(c.x, 0, c.z, yaw, len / LOG_LEN, c.h / LOG_D, (c.h * 1.05) / LOG_D), color: tint(spotHash(c.x, c.z, 2), 0.12) });
        break;
      }
      case 'car': {
        // 45% intact, 35% abandoned, 20% burnt out (that one keeps its own colours).
        // Parked in town they're all intact; out in the country, anything goes.
        const v = c.rot !== undefined && c.z < -140 ? 0 : h < 0.45 ? 0 : h < 0.8 ? 1 : 2;
        const color = v === 2 ? new THREE.Color(1, 1, 1) : new THREE.Color(CAR_PAINT[Math.floor(h2 * CAR_PAINT.length)]);
        const alongX = c.w >= c.d;
        const turns = c.rot ?? (alongX ? 0 : 1) + (spotHash(c.x, c.z, 8) < 0.5 ? 0 : 2);
        const len = alongX ? c.w : c.d, wid = alongX ? c.d : c.w;
        out.sedans.push({ variant: v, matrix: mat(c.x, 0, c.z, (turns * Math.PI) / 2, len / 4.4, 1, wid / 1.9), color });
        break;
      }
      case 'truck': {
        const alongX = c.w >= c.d;
        const len = alongX ? c.w : c.d, wid = alongX ? c.d : c.w;
        out.trucks.push({ variant: 0, matrix: mat(c.x, 0, c.z, ((c.rot ?? 0) * Math.PI) / 2, len / 6.2, 1, wid / 2.4), color: new THREE.Color(TRUCK_PAINT[Math.floor(h2 * TRUCK_PAINT.length)]) });
        break;
      }
      case 'planter': {
        // A street tree: always a broadleaf, a touch smaller, no undergrowth.
        const k = 0.72 + h2 * 0.18;
        out.broadleaves.push({ variant: pick(counts.broadleaves, h2), matrix: mat(c.x, 0, c.z, h * 6.283, k, k, k), color: tint(spotHash(c.x, c.z, 2), 0.18) });
        break;
      }
      case 'barrier': {
        const alongX = c.w >= c.d;
        out.barriers.push({ variant: 0, matrix: mat(c.x, 0, c.z, alongX ? 0 : Math.PI / 2, alongX ? c.w : c.d, c.h, alongX ? c.d : c.w) });
        break;
      }
      default: break; // 'cabin' boxes are the upper colliders of a vehicle: drawn by it
    }
  }

  // Where the road meets the hills: a barrier across it on each side.
  // (A road that ends at a gate gets no barrier at that end.)
  if (road) for (const x of road.toX === undefined ? [bounds.minX - 0.4, bounds.maxX + 0.4] : [bounds.minX - 0.4]) {
    out.barriers.push({ variant: 0, matrix: mat(x, 0, road.z, Math.PI / 2, road.width * 0.8, 0.9, 0.6) });
  }

  // Open ground: bushes in loose clumps and stones, more where the grass grows rough.
  const area = (bounds.maxX - bounds.minX) * (bounds.maxZ - bounds.minZ);
  const clumps = Math.round(area / 260);
  for (let i = 0; i < clumps; i++) {
    const x = bounds.minX + r() * (bounds.maxX - bounds.minX), z = bounds.minZ + r() * (bounds.maxZ - bounds.minZ);
    const n = 1 + Math.floor(r() * 3);
    for (let j = 0; j < n; j++) addBush(x + (r() - 0.5) * 3, z + (r() - 0.5) * 3, 0.55 + r() * 0.6);
  }
  const stones = Math.round(area / 90);
  for (let i = 0; i < stones; i++) {
    const x = bounds.minX + r() * (bounds.maxX - bounds.minX), z = bounds.minZ + r() * (bounds.maxZ - bounds.minZ);
    addPebble(x, z, 0.12 + r() * 0.25);
  }
  // Gravel kicked onto the road's shoulders.
  if (road) for (let x = bounds.minX; x < (road.toX ?? bounds.maxX); x += 2.2) {
    const side = r() < 0.5 ? -1 : 1;
    const z = road.z + side * (road.width / 2 + 0.4 + r() * 1.2);
    if (r() < 0.6) addPebble(x + r() * 2, z, 0.08 + r() * 0.12);
  }
  return out;
}
