/**
 * A farm between the open country and the town: a fenced yard of packed dirt with a
 * farmhouse, a red barn with a hay loft, two silos, a tractor, a water trough and
 * stacked bales; a gravel track in from the trail; and the fields beyond it (wheat,
 * stubble with round bales, rows of cabbages), with a wind pump at the corner.
 *
 * `buildFarm(ox, oz)` puts the farm's south-west corner at (ox, oz) and returns what
 * a map needs, the same shape of data as fps/town.ts: collision boxes, the buildings
 * (StructureSpecs, drawn by scene/props/House), the plates inside them, the ground
 * to keep the grass off, and the props and fields for scene/FarmScenery to draw.
 * Pure data and deterministic.
 */
import type { CoverBox } from './FpsSim';
import { structureCover, structureFootprint, structurePickups, type Quarter, type StructureSpec, type Vec2 } from './structures';
import { seeded, type Rect } from './town';

export type Crop = 'wheat' | 'stubble' | 'cabbage';
export interface CropField { rect: Rect; crop: Crop; /** Rows run along x (else along z). */ alongX: boolean }
/** A post-and-rail fence from `from` to `to` (axis-aligned). */
export interface FenceRun { from: Vec2; to: Vec2 }
export interface FarmProp {
  kind: 'silo' | 'tractor' | 'squarebales' | 'roundbale' | 'trough' | 'windpump' | 'scarecrow';
  x: number; z: number; rot: Quarter;
  /** Footprint and height, where the model is sized to its box (bale stacks). */
  w?: number; d?: number; h?: number;
}

export interface FarmLayout {
  area: Rect;
  /** Packed dirt round the buildings. */
  yard: Rect;
  /** Gravel tracks. */
  tracks: Rect[];
  fields: CropField[];
  fences: FenceRun[];
  structures: StructureSpec[];
  cover: CoverBox[];
  props: FarmProp[];
  pickups: { kind: 'plate' | 'grenade'; pos: Vec2; y?: number }[];
  clearings: Rect[];
}

/** A fence's collider: thin, and low enough to vault (jump + mantle). */
export const FENCE_H = 1.05;
const FENCE_T = 0.15;
/** A large square bale: 2.4 m long, 1.2 m wide, 0.9 m tall. */
export const BALE = { l: 2.4, w: 1.2, h: 0.9 };
/** A silo's radius (its collider is the square inside it, near enough). */
export const SILO_R = 2.4;

const r2 = (v: number) => Math.round(v * 100) / 100;

export function buildFarm(ox = 22, oz = -64): FarmLayout {
  const r = seeded(9113);
  const P = (x: number, z: number): Vec2 => [r2(ox + x), r2(oz + z)];
  const R = (x0: number, x1: number, z0: number, z1: number): Rect =>
    ({ minX: ox + Math.min(x0, x1), maxX: ox + Math.max(x0, x1), minZ: oz + Math.min(z0, z1), maxZ: oz + Math.max(z0, z1) });

  const area = R(0, 66, 0, -76);
  const yard = R(12, 50, -6, -40);
  const tracks = [
    R(-14, 12, -24, -28),   // in from the trail to the yard's west gate
    R(0, 66, -40, -44),     // along the top of the yard, between it and the fields
    R(34, 38, -44, -76),    // up between the fields
  ];
  const fields: CropField[] = [
    { rect: R(0, 34, -45, -60), crop: 'wheat', alongX: true },
    { rect: R(0, 34, -62, -76), crop: 'stubble', alongX: true },
    { rect: R(39, 66, -45, -76), crop: 'cabbage', alongX: false },
  ];

  const structures: StructureSpec[] = [
    { type: 'farmhouse', x: P(18, -14)[0], z: P(18, -14)[1], rot: 1 }, // door to the yard (east)
    { type: 'barn', x: P(40, -22)[0], z: P(40, -22)[1], rot: 3 },      // big door to the yard (west)
  ];
  const cover: CoverBox[] = structures.flatMap(structureCover);
  const props: FarmProp[] = [];
  const add = (p: FarmProp, box: Omit<CoverBox, 'x' | 'z'> | null) => {
    props.push(p);
    if (box) cover.push({ x: p.x, z: p.z, ...box });
  };

  // Silos, on the yard's east side either side of the barn.
  for (const [x, z] of [P(47.5, -10), P(47.5, -34)]) {
    add({ kind: 'silo', x, z, rot: 0 }, { w: SILO_R * 1.5, d: SILO_R * 1.5, h: 11, kind: 'silo' });
  }
  // The tractor (nose to +x), parked by the bales.
  {
    const [x, z] = P(30, -33);
    props.push({ kind: 'tractor', x, z, rot: 0 });
    cover.push({ x, z, w: 3.8, d: 1.9, h: 1.55, kind: 'tractor', rot: 0 });
    cover.push({ x: r2(x - 0.55), z, w: 1.3, d: 1.4, h: 2.75, kind: 'cabin' });
  }
  // Water trough by the house.
  { const [x, z] = P(28, -9); add({ kind: 'trough', x, z, rot: 0 }, { w: 2.4, d: 0.7, h: 0.7, kind: 'trough' }); }
  // Square bales: a stack two high with a single course in front (a step up).
  {
    const [x, z] = P(21, -36.6);
    add({ kind: 'squarebales', x, z, rot: 0, w: BALE.l, d: BALE.w * 2, h: BALE.h * 2 }, { w: BALE.l, d: BALE.w * 2, h: BALE.h * 2, kind: 'bale' });
    const [x2, z2] = P(22.8, -36.6);
    add({ kind: 'squarebales', x: x2, z: z2, rot: 1, w: BALE.w, d: BALE.l, h: BALE.h }, { w: BALE.w, d: BALE.l, h: BALE.h, kind: 'bale' }); // the step up
    const [x3, z3] = P(43, -38);
    add({ kind: 'squarebales', x: x3, z: z3, rot: 0, w: BALE.l * 2, d: BALE.w, h: BALE.h * 3 }, { w: BALE.l * 2, d: BALE.w, h: BALE.h * 3, kind: 'bale' });
  }
  // Round bales left lying in the stubble, axis along x or z.
  for (let i = 0, tries = 0; i < 9 && tries < 80; tries++) {
    const f = fields[1].rect;
    const x = r2(f.minX + 3 + r() * (f.maxX - f.minX - 6)), z = r2(f.minZ + 2.5 + r() * (f.maxZ - f.minZ - 5));
    if (cover.some((c) => Math.abs(c.x - x) < 3.2 && Math.abs(c.z - z) < 3.2)) continue;
    const rot: Quarter = r() < 0.5 ? 0 : 1;
    add({ kind: 'roundbale', x, z, rot }, { w: rot ? 1.5 : 1.25, d: rot ? 1.25 : 1.5, h: 1.5, kind: 'bale' });
    i++;
  }
  // The wind pump at the corner of the wheat (its four legs are what you bump into).
  {
    const [x, z] = P(4, -42);
    props.push({ kind: 'windpump', x, z, rot: 0 });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) cover.push({ x: r2(x + sx * 0.9), z: r2(z + sz * 0.9), w: 0.2, d: 0.2, h: 8, kind: 'street' });
  }
  // A scarecrow in the wheat (no collider: it's sticks and straw).
  { const [x, z] = P(18, -52); props.push({ kind: 'scarecrow', x, z, rot: 0 }); }

  // The yard fence, with gates where the tracks come in.
  const fences: FenceRun[] = [
    { from: P(11, -5), to: P(51, -5) },
    { from: P(51, -5), to: P(51, -41) },
    { from: P(11, -41), to: P(34, -41) }, { from: P(38, -41), to: P(51, -41) },
    { from: P(11, -5), to: P(11, -23.5) }, { from: P(11, -28.5), to: P(11, -41) },
  ];
  for (const f of fences) {
    const alongX = f.from[1] === f.to[1];
    const len = Math.abs(alongX ? f.to[0] - f.from[0] : f.to[1] - f.from[1]);
    cover.push({
      x: r2((f.from[0] + f.to[0]) / 2), z: r2((f.from[1] + f.to[1]) / 2),
      w: alongX ? len : FENCE_T, d: alongX ? FENCE_T : len, h: FENCE_H, kind: 'fence',
    });
  }

  const pickups = structures.flatMap(structurePickups);
  const clearings: Rect[] = [yard, ...tracks, ...fields.map((f) => f.rect), ...structures.map((s) => structureFootprint(s, 0.6))];
  return { area, yard, tracks, fields, fences, structures, cover, props, pickups, clearings };
}
