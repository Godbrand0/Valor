/**
 * A container port on the coast: a concrete apron behind a gatehouse where the
 * country road comes in, the harbour office, two warehouses (pallet racks inside),
 * a yard of shipping containers stacked one to three high in blocks with lanes
 * between them, steel stairs up onto some of the stacks, two gantry cranes on the
 * quay, bollards along the edge, and a ship alongside.
 *
 * `buildPort(...)` returns the same shape of data as fps/town.ts and fps/farm.ts.
 * Containers are ONE box per stack (h = layers × CONTAINER.h): you can stand on
 * top, crouch between them, and only the stairs get you up there. Pure data.
 */
import type { CoverBox } from './FpsSim';
import { structureCover, structurePickups, toWorld, type Quarter, type StructureSpec, type Vec2 } from './structures';
import { truckBoxes, seeded, type Rect } from './town';

/** An ISO 20-ft box: 6.06 × 2.44 m, 2.59 m tall. */
export const CONTAINER = { l: 6.06, w: 2.44, h: 2.59 };
/** Stair steps (the same rule as a house's: ≤ 0.26 m rise, 0.3 m tread). */
const RISE_MAX = 0.26, TREAD = 0.3;

export interface ContainerStack { x: number; z: number; layers: number; /** Paint index per layer, bottom up. */ paint: number[] }
export interface PortProp {
  kind: 'crane' | 'lighttower' | 'forklift' | 'booth' | 'boom' | 'pallets' | 'stair';
  x: number; z: number; rot: Quarter;
  w?: number; d?: number; h?: number; y0?: number;
}
export interface PortLayout {
  area: Rect;
  /** The concrete apron (everything inside the gate). */
  apron: Rect;
  /** x of the quay edge: the sea is beyond it. */
  quayX: number;
  /** The painted lane from the gate to the quay. */
  lane: Rect;
  stacks: ContainerStack[];
  /** Every step of every stair (for the renderer: one box each). */
  steps: CoverBox[];
  structures: StructureSpec[];
  cover: CoverBox[];
  props: PortProp[];
  pickups: { kind: 'plate' | 'grenade'; pos: Vec2; y?: number }[];
  clearings: Rect[];
  /** The ship moored alongside (scenery only: beyond the quay). */
  ship: { x: number; z: number; length: number; beam: number };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Free-standing stairs from `y0` up to `y1`: (x,z) is the middle of the bottom
 * step's front edge, climbing along `dir`, `w` wide. Each step is a solid box from
 * y0 (so you can't walk under it) — the body's step-up walks it.
 */
export function stairBoxes(x: number, z: number, w: number, dir: 'x+' | 'x-' | 'z+' | 'z-', y0: number, y1: number): CoverBox[] {
  const n = Math.ceil((y1 - y0) / RISE_MAX - 1e-6), rise = (y1 - y0) / n;
  const [ux, uz] = dir === 'x+' ? [1, 0] : dir === 'x-' ? [-1, 0] : dir === 'z+' ? [0, 1] : [0, -1];
  const out: CoverBox[] = [];
  for (let i = 0; i < n; i++) {
    const c = (i + 0.5) * TREAD;
    const b: CoverBox = {
      x: r2(x + ux * c), z: r2(z + uz * c), w: ux ? TREAD : w, d: ux ? w : TREAD,
      h: Math.round((y0 + (i + 1) * rise) * 1000) / 1000, kind: 'stair',
    };
    if (y0 > 0.001) b.y0 = y0;
    out.push(b);
  }
  return out;
}
/** Length of a flight from y0 to y1. */
export const stairRun = (y0: number, y1: number) => Math.ceil((y1 - y0) / RISE_MAX - 1e-6) * TREAD;

export function buildPort(westX = 100, quayX = 184, southZ = 40, northZ = -80, roadZ = -20): PortLayout {
  const r = seeded(5051);
  const area: Rect = { minX: westX, maxX: quayX, minZ: northZ, maxZ: southZ };
  const apron = area;
  const lane: Rect = { minX: westX, maxX: quayX, minZ: roadZ - 4, maxZ: roadZ + 4 };
  const cover: CoverBox[] = [];
  const props: PortProp[] = [];
  const pickups: PortLayout['pickups'] = [];

  // ── Buildings along the west side: office by the gate, a warehouse each end ──
  const structures: StructureSpec[] = [
    { type: 'portoffice', x: westX + 12, z: roadZ - 16, rot: 1 },
    { type: 'warehouse', x: westX + 16, z: northZ + 16, rot: 1 },
    { type: 'warehouse', x: westX + 16, z: southZ - 16, rot: 1 },
  ];
  cover.push(...structures.flatMap(structureCover));
  pickups.push(...structures.flatMap(structurePickups));
  // Pallet racks inside each warehouse (local space: doors on +z, which faces east).
  const racks: [number, number, number, number, number][] = [
    [-9, -4, 3, 1.2, 2.2], [-3, -4, 3, 1.2, 1.4], [3, -4, 3, 1.2, 2.2], [9, -4.2, 3, 1.2, 1.4],
    [-9.5, 2.2, 2.4, 1.2, 1.2], [9.5, 2.5, 2.4, 1.2, 2.2], [0.5, 1.5, 1.2, 1.2, 1.0],
  ];
  for (const s of structures.filter((t) => t.type === 'warehouse')) {
    for (const [lx, lz, w, d, h] of racks) {
      const [x, z] = toWorld(s, [lx, lz]);
      const odd = s.rot % 2 === 1;
      const b = { x: r2(x), z: r2(z), w: odd ? d : w, d: odd ? w : d, h };
      cover.push({ ...b, kind: 'pallet' });
      props.push({ kind: 'pallets', ...b, rot: 0 });
    }
  }

  // ── The gate: a booth and a boom across the road ──
  props.push({ kind: 'booth', x: westX + 4, z: roadZ + 5.6, rot: 0 });
  cover.push({ x: westX + 4, z: roadZ + 5.6, w: 2.2, d: 2.2, h: 2.8, kind: 'booth' });
  props.push({ kind: 'boom', x: westX + 4, z: roadZ, rot: 0 });

  // ── The container yard: two columns of blocks, 3 boxes long × 5 wide ──
  const COLS = [westX + 32, westX + 54.2];       // west edge of each column
  const BLOCK_Z = [northZ + 4, northZ + 21.2, northZ + 38.4, roadZ + 5, roadZ + 22.2, roadZ + 39.4];
  const stacks: ContainerStack[] = [];
  const steps: CoverBox[] = [];
  const PAINTS = 7;
  for (let ci = 0; ci < COLS.length; ci++) for (let bi = 0; bi < BLOCK_Z.length; bi++) {
    const x0 = COLS[ci], z0 = BLOCK_Z[bi];
    if (z0 + 5 * CONTAINER.w > southZ - 2) continue;
    // Which slot the stair reaches, and how high it must be there.
    const stairSlot = ci === 1 ? { col: 2, row: 4, layers: 2 } : { col: 0, row: 0, layers: 1 };
    for (let col = 0; col < 3; col++) for (let row = 0; row < 5; row++) {
      const isStair = col === stairSlot.col && row === stairSlot.row;
      const roll = r();
      let layers = roll < 0.1 ? 0 : roll < 0.42 ? 1 : roll < 0.84 ? 2 : 3;
      if (isStair) layers = stairSlot.layers;
      if (!layers) continue;
      const x = r2(x0 + (col + 0.5) * CONTAINER.l), z = r2(z0 + (row + 0.5) * CONTAINER.w);
      stacks.push({ x, z, layers, paint: Array.from({ length: layers }, () => Math.floor(r() * PAINTS)) });
      cover.push({ x, z, w: CONTAINER.l, d: CONTAINER.w, h: r2(layers * CONTAINER.h), kind: 'container' });
      // A plate waiting on top of every stack a stair reaches.
      if (isStair) pickups.push({ kind: 'plate', pos: [x, z], y: r2(layers * CONTAINER.h) });
    }
    // The stair runs along the block's outer face and tops out beside its slot.
    const top = stairSlot.layers * CONTAINER.h;
    const slotZ = z0 + (stairSlot.row + 0.5) * CONTAINER.w;
    const run = stairRun(0, top);
    const sx = ci === 1 ? x0 + 3 * CONTAINER.l + 0.75 : x0 - 0.75;
    const flight = stairSlot.row === 4
      ? stairBoxes(r2(sx), r2(slotZ + TREAD / 2 - run), 1.1, 'z+', 0, top)
      : stairBoxes(r2(sx), r2(slotZ - TREAD / 2 + run), 1.1, 'z-', 0, top);
    steps.push(...flight);
    cover.push(...flight);
    props.push({ kind: 'stair', x: r2(sx), z: r2(slotZ), rot: 0, h: top });
  }

  // ── The quay: two gantry cranes on rails, bollards along the edge ──
  const legX = [quayX - 8, quayX - 1.5];
  for (const cz of [roadZ - 20, roadZ + 30]) {
    props.push({ kind: 'crane', x: (legX[0] + legX[1]) / 2, z: cz, rot: 0 });
    for (const lx of legX) for (const dz of [-6, 6]) cover.push({ x: lx, z: cz + dz, w: 1.2, d: 1.2, h: 26, kind: 'crane' });
  }
  for (let z = northZ + 5; z < southZ - 2; z += 10) {
    if (cover.some((c) => c.kind === 'crane' && Math.abs(c.z - z) < 2)) continue;
    cover.push({ x: quayX - 0.6, z, w: 0.45, d: 0.45, h: 0.75, kind: 'bollard' });
  }
  // Light towers in the lanes between the columns.
  const midLane = COLS[0] + 3 * CONTAINER.l + (COLS[1] - COLS[0] - 3 * CONTAINER.l) / 2;
  for (const z of [northZ + 18.7, roadZ - 1.4, roadZ + 20.6]) {
    props.push({ kind: 'lighttower', x: r2(midLane), z: r2(z), rot: 0 });
    cover.push({ x: r2(midLane), z: r2(z), w: 0.6, d: 0.6, h: 24, kind: 'street' });
  }
  // Forklifts and lorries at work.
  for (const [x, z, rot] of [[westX + 26, northZ + 36, 1], [westX + 62, roadZ + 1.5, 0], [quayX - 5, roadZ + 12, 3]] as [number, number, Quarter][]) {
    props.push({ kind: 'forklift', x, z, rot });
    const odd = rot % 2 === 1;
    cover.push({ x, z, w: odd ? 1.3 : 2.6, d: odd ? 2.6 : 1.3, h: 2.2, kind: 'forklift' });
  }
  // Lorries backed up to the warehouse doors (cab away from the door).
  for (const z of [northZ + 10, southZ - 22]) cover.push(...truckBoxes(westX + 27.5, z, 0));
  // Pallets stacked outside.
  for (const [x, z, h] of [[westX + 5, northZ + 34, 1.2], [westX + 5, southZ - 36, 2.0], [westX + 26, southZ - 6, 1.4]] as [number, number, number][]) {
    cover.push({ x, z, w: 2.4, d: 1.2, h, kind: 'pallet' });
    props.push({ kind: 'pallets', x, z, w: 2.4, d: 1.2, h, rot: 0 });
  }

  const ship = { x: quayX + 13, z: (northZ + southZ) / 2 - 6, length: 110, beam: 20 };
  const clearings: Rect[] = [apron];
  return { area, apron, quayX, lane, stacks, steps, structures, cover, props, pickups, clearings, ship };
}
