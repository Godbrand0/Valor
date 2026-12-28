/**
 * Buildings you can walk into. One PLAN (local space, front door facing +z) is the
 * single source of truth for both sides of a building:
 *   - the sim gets its collision boxes from `structureCover` (walls block bodies and
 *     bullets; a window is only its sill, so you can see and shoot through it, and
 *     a doorway is open);
 *   - the scene draws it from the same plan (scene/props/House.tsx).
 * A `StructureSpec` drops a plan anywhere in any map, turned in quarter turns, so the
 * same house can stand in any level, as many times as you like.
 */
import type { CoverBox } from './FpsSim';

export type Quarter = 0 | 1 | 2 | 3;
export type Vec2 = [number, number];

/** A gap in a wall run: `at` is its centre along the run (from `from`), `w` its width.
 *  A window may set its own `sill` (a shopfront sits low). */
export interface Opening { at: number; w: number; kind: 'door' | 'window'; sill?: number }
/** A straight, axis-aligned wall from `from` to `to` (local metres). */
export interface WallRun { from: Vec2; to: Vec2; openings: Opening[] }
export interface RoomPlan { name: string; min: Vec2; max: Vec2; floor: 'wood' | 'tile' | 'concrete'; paint: string }
export interface PickupSpot { kind: 'plate' | 'grenade'; at: Vec2 }

/** One storey: its walls (outer and inner), its rooms and what lies on its floor. */
export interface FloorPlan {
  walls: WallRun[];
  rooms: RoomPlan[];
  pickups: PickupSpot[];
}

/**
 * A straight flight of stairs from storey `level` up to `level + 1`. (x,z) is the
 * middle of its BOTTOM step's front edge; it climbs along `dir`. Every step is a box
 * standing on the storey's floor, each STEP_RISE taller than the last, so the body's
 * ordinary step-up (fps/jump STEP_UP) walks it — no special stair code anywhere.
 * The floor above gets a hole over the flight and a rail round the open sides.
 */
export interface StairPlan { level: number; x: number; z: number; w: number; dir: 'x+' | 'x-' | 'z+' | 'z-' }

/** The outside: plaster, the band at the foot of the walls, roof tiles, timber trim. */
export interface Look { plaster: string; plinth: string; roof: string; trim: string }

export interface HousePlan extends FloorPlan {
  width: number;   // along local x
  depth: number;   // along local z
  height: number;  // one storey's wall height, floor to ceiling
  thick: number;   // wall thickness
  sill: number;    // window sill height
  lintel: number;  // top of a window opening
  doorTop: number; // top of a doorway
  /** Storeys above the ground floor (which is the plan itself), bottom up. */
  upper?: FloorPlan[];
  stairs?: StairPlan[];
  roof?: 'gable' | 'flat';
  /** A gable's height over the eaves (m, default 1.7): a barn's is steeper. */
  roofRise?: number;
  look?: Look;
}

/** Floor slab between storeys (m): a storey is `height + SLAB` tall. */
export const SLAB = 0.2;
/** Stair geometry: 12 steps of 0.25 m climb one 3 m storey, each 0.3 m deep. */
export const STEP_RISE_MAX = 0.26;
export const TREAD = 0.3;

export const storeyHeight = (plan: HousePlan) => plan.height + SLAB;
export const floorsOf = (plan: HousePlan): FloorPlan[] => [plan, ...(plan.upper ?? [])];
/** Height of storey k's floor. */
export const levelBase = (plan: HousePlan, k: number) => k * storeyHeight(plan);
/** Where the walls stop and the roof starts. */
export const eavesOf = (plan: HousePlan) => levelBase(plan, floorsOf(plan).length - 1) + plan.height;

/** A flight's steps: how many, how tall, and the local rect of each tread. */
export function stairSteps(plan: HousePlan, st: StairPlan): { n: number; rise: number; steps: { cx: number; cz: number; w: number; d: number }[]; rect: { minX: number; maxX: number; minZ: number; maxZ: number } } {
  const SH = storeyHeight(plan);
  const n = Math.ceil(SH / STEP_RISE_MAX - 1e-6);
  const rise = SH / n;
  const [ux, uz] = st.dir === 'x+' ? [1, 0] : st.dir === 'x-' ? [-1, 0] : st.dir === 'z+' ? [0, 1] : [0, -1];
  const steps: { cx: number; cz: number; w: number; d: number }[] = [];
  for (let i = 0; i < n; i++) {
    const c = (i + 0.5) * TREAD;
    steps.push({ cx: st.x + ux * c, cz: st.z + uz * c, w: ux !== 0 ? TREAD : st.w, d: ux !== 0 ? st.w : TREAD });
  }
  const run = n * TREAD;
  const ex = st.x + ux * run, ez = st.z + uz * run;
  const rect = ux !== 0
    ? { minX: Math.min(st.x, ex), maxX: Math.max(st.x, ex), minZ: st.z - st.w / 2, maxZ: st.z + st.w / 2 }
    : { minX: st.x - st.w / 2, maxX: st.x + st.w / 2, minZ: Math.min(st.z, ez), maxZ: Math.max(st.z, ez) };
  return { n, rise, steps, rect };
}

type Rect = { minX: number; maxX: number; minZ: number; maxZ: number };
/** `r` minus `hole`, as up to four rects. */
function subtract(r: Rect, h: Rect): Rect[] {
  if (h.minX >= r.maxX || h.maxX <= r.minX || h.minZ >= r.maxZ || h.maxZ <= r.minZ) return [r];
  const out: Rect[] = [];
  if (h.minX > r.minX) out.push({ ...r, maxX: h.minX });
  if (h.maxX < r.maxX) out.push({ ...r, minX: h.maxX });
  const x0 = Math.max(r.minX, h.minX), x1 = Math.min(r.maxX, h.maxX);
  if (h.minZ > r.minZ) out.push({ minX: x0, maxX: x1, minZ: r.minZ, maxZ: h.minZ });
  if (h.maxZ < r.maxZ) out.push({ minX: x0, maxX: x1, minZ: h.maxZ, maxZ: r.maxZ });
  return out;
}
export function subtractAll(r: Rect, holes: Rect[]): Rect[] {
  let rs = [r];
  for (const h of holes) rs = rs.flatMap((x) => subtract(x, h));
  return rs.filter((x) => x.maxX - x.minX > 0.01 && x.maxZ - x.minZ > 0.01);
}

/** The holes cut in storey k's floor: one over each flight arriving from below. */
export function floorHoles(plan: HousePlan, k: number): Rect[] {
  return (plan.stairs ?? []).filter((st) => st.level === k - 1).map((st) => stairSteps(plan, st).rect);
}

/** The slab under storey k (k ≥ 1), local rects, holes cut out. */
export function slabRects(plan: HousePlan, k: number): Rect[] {
  const hw = plan.width / 2, hd = plan.depth / 2;
  return subtractAll({ minX: -hw, maxX: hw, minZ: -hd, maxZ: hd }, floorHoles(plan, k));
}

/** Rails round a stairwell, local (thin boxes along its open sides, on storey k).
 *  The top end stays open (that's where you step off); a side against an outer
 *  wall needs none. */
export function stairRails(plan: HousePlan, st: StairPlan): { cx: number; cz: number; w: number; d: number }[] {
  const { rect } = stairSteps(plan, st);
  const T = 0.07, hw = plan.width / 2 - plan.thick, hd = plan.depth / 2 - plan.thick;
  const out: { cx: number; cz: number; w: number; d: number }[] = [];
  const alongX = st.dir[0] === 'x';
  const topEnd = st.dir === 'x+' ? rect.maxX : st.dir === 'x-' ? rect.minX : st.dir === 'z+' ? rect.maxZ : rect.minZ;
  const atWall = (v: number, lim: number) => Math.abs(Math.abs(v) - lim) < 0.12 || Math.abs(v) > lim;
  if (alongX) {
    for (const z of [rect.minZ - T / 2, rect.maxZ + T / 2]) if (!atWall(z, hd)) out.push({ cx: (rect.minX + rect.maxX) / 2, cz: z, w: rect.maxX - rect.minX, d: T });
    const bottom = topEnd === rect.maxX ? rect.minX - T / 2 : rect.maxX + T / 2;
    if (!atWall(bottom, hw)) out.push({ cx: bottom, cz: (rect.minZ + rect.maxZ) / 2, w: T, d: rect.maxZ - rect.minZ + T * 2 });
  } else {
    for (const x of [rect.minX - T / 2, rect.maxX + T / 2]) if (!atWall(x, hw)) out.push({ cx: x, cz: (rect.minZ + rect.maxZ) / 2, w: T, d: rect.maxZ - rect.minZ });
    const bottom = topEnd === rect.maxZ ? rect.minZ - T / 2 : rect.maxZ + T / 2;
    if (!atWall(bottom, hd)) out.push({ cx: (rect.minX + rect.maxX) / 2, cz: bottom, w: rect.maxX - rect.minX + T * 2, d: T });
  }
  return out;
}
export const RAIL_H = 1.0;

/**
 * A one-bedroom bungalow, 10 × 8 m: a parlor across the front, a bedroom and a
 * bathroom behind it. One open doorway (no door), two windows: one beside the
 * doorway looking out the front, one in the bedroom's side wall. An armor plate in
 * each room.
 */
export const HOUSE_1BR: HousePlan = {
  width: 10, depth: 8, height: 2.8, thick: 0.22, sill: 0.95, lintel: 2.1, doorTop: 2.2,
  walls: [
    // outside
    { from: [-5, 4], to: [5, 4], openings: [{ at: 3.8, w: 1.4, kind: 'door' }, { at: 7.6, w: 1.6, kind: 'window' }] },
    { from: [-5, -4], to: [5, -4], openings: [] },
    { from: [-5, -4], to: [-5, 4], openings: [{ at: 1.8, w: 1.4, kind: 'window' }] },
    { from: [5, -4], to: [5, 4], openings: [] },
    // inside: parlor | bedroom + bathroom, then bedroom | bathroom
    { from: [-5, 0], to: [5, 0], openings: [{ at: 2.4, w: 1.1, kind: 'door' }, { at: 8.5, w: 0.95, kind: 'door' }] },
    { from: [2, -4], to: [2, 0], openings: [] },
  ],
  rooms: [
    { name: 'parlor', min: [-5, 0], max: [5, 4], floor: 'wood', paint: '#b49d7e' },
    { name: 'bedroom', min: [-5, -4], max: [2, 0], floor: 'wood', paint: '#7f95a6' },
    { name: 'bathroom', min: [2, -4], max: [5, 0], floor: 'tile', paint: '#bccdca' },
  ],
  pickups: [
    { kind: 'plate', at: [1.6, 2.3] },
    { kind: 'plate', at: [-3.4, -2.4] },
    { kind: 'plate', at: [3.5, -2.2] },
  ],
};

// ── More of the street: a two-storey family house, a corner shop, a block of flats ──

const W = (from: Vec2, to: Vec2, ...openings: Opening[]): WallRun => ({ from, to, openings });
const win = (at: number, w: number, sill?: number): Opening => ({ at, w, kind: 'window', sill });
const door = (at: number, w: number): Opening => ({ at, w, kind: 'door' });

/**
 * A two-storey house, 9 × 8 m. Downstairs a living room across the front and a
 * kitchen behind it; a straight flight up the back wall to a landing, then two
 * bedrooms over the living room. A plate on each floor.
 */
export const HOUSE_2STOREY: HousePlan = {
  width: 9, depth: 8, height: 2.8, thick: 0.22, sill: 0.95, lintel: 2.1, doorTop: 2.2,
  walls: [
    W([-4.5, 4], [4.5, 4], door(2.5, 1.2), win(6.5, 1.6)),
    W([-4.5, -4], [4.5, -4], win(6.8, 1.2)),
    W([-4.5, -4], [-4.5, 4], win(6, 1.4)),
    W([4.5, -4], [4.5, 4], win(2, 1.2)),
    W([-4.5, 0], [4.5, 0], door(4.5, 1.6)),
  ],
  rooms: [
    { name: 'living', min: [-4.5, 0], max: [4.5, 4], floor: 'wood', paint: '#a8957a' },
    { name: 'kitchen', min: [-4.5, -4], max: [4.5, 0], floor: 'tile', paint: '#c7c0a4' },
  ],
  pickups: [{ kind: 'plate', at: [2.5, 2] }],
  stairs: [{ level: 0, x: -3.4, z: -3.35, w: 1.0, dir: 'x+' }],
  upper: [{
    walls: [
      W([-4.5, 4], [4.5, 4], win(2.5, 1.4), win(6.75, 1.2)),
      W([-4.5, -4], [4.5, -4], win(7.5, 0.8)),
      W([-4.5, -4], [-4.5, 4], win(6, 1.2)),
      W([4.5, -4], [4.5, 4], win(5.5, 1.2)),
      W([-4.5, -2.5], [4.5, -2.5], door(5.2, 1.0), door(7.4, 1.0)),
      W([1.4, -2.5], [1.4, 4]),
    ],
    rooms: [
      { name: 'landing', min: [-4.5, -4], max: [4.5, -2.5], floor: 'wood', paint: '#b7a88c' },
      { name: 'bedroom', min: [-4.5, -2.5], max: [1.4, 4], floor: 'wood', paint: '#8fa39a' },
      { name: 'bedroom 2', min: [1.4, -2.5], max: [4.5, 4], floor: 'wood', paint: '#b49fa4' },
    ],
    pickups: [{ kind: 'plate', at: [-2, 1] }, { kind: 'plate', at: [3, 1.5] }],
  }],
  roof: 'gable',
  look: { plaster: '#cfd1c8', plinth: '#6c6a62', roof: '#4f5459', trim: '#3d3a36' },
};

/** A corner shop, 12 × 8 m: a glass front either side of a wide doorway, the
 *  shop floor, and a storeroom behind with a back door. Flat roof. */
export const SHOP: HousePlan = {
  width: 12, depth: 8, height: 3.2, thick: 0.22, sill: 0.95, lintel: 2.5, doorTop: 2.5,
  walls: [
    W([-6, 4], [6, 4], win(2.2, 3.4, 0.5), door(6, 1.8), win(9.8, 3.4, 0.5)),
    W([-6, -4], [6, -4], door(9, 1.1)),
    W([-6, -4], [-6, 4], win(5, 1.2)),
    W([6, -4], [6, 4]),
    W([-6, -1.5], [6, -1.5], door(2.5, 1.1)),
  ],
  rooms: [
    { name: 'shop', min: [-6, -1.5], max: [6, 4], floor: 'tile', paint: '#e2dccd' },
    { name: 'store', min: [-6, -4], max: [6, -1.5], floor: 'concrete', paint: '#a19e95' },
  ],
  pickups: [{ kind: 'plate', at: [-1.5, 1.2] }, { kind: 'plate', at: [3.5, -2.8] }],
  roof: 'flat',
  look: { plaster: '#d9cbb0', plinth: '#5d5850', roof: '#6b6a66', trim: '#2f4a4a' },
};

/** One storey of the flats: stairwell on the west, a flat (living room, bedroom,
 *  bathroom) beside it. `level` picks the stairwell door and windows. */
function aptFloor(level: number, pickup: Vec2): FloorPlan {
  const wellDoor = level === 0 ? door(9.2, 1.0) : level === 1 ? door(0.75, 1.0) : door(7.5, 1.0);
  return {
    walls: [
      W([-7, 5], [7, 5], level === 0 ? door(1.3, 1.4) : win(1.3, 1.0), win(5, 1.6), win(10.5, 1.6)),
      W([-7, -5], [7, -5], win(4, 1.4), win(12, 0.8)),
      W([-7, -5], [-7, 5], ...(level > 0 ? [win(5, 1.0)] : [])),
      W([7, -5], [7, 5], win(7.5, 1.4)),
      W([-4.4, -5], [-4.4, 5], wellDoor),
      W([-4.4, 0], [7, 0], door(7, 1.0)),
      W([3.5, -5], [3.5, 0], door(4, 1.0)),
    ],
    rooms: [
      { name: 'stairwell', min: [-7, -5], max: [-4.4, 5], floor: 'concrete', paint: '#bdb7ab' },
      { name: 'living', min: [-4.4, 0], max: [7, 5], floor: 'wood', paint: ['#a99a80', '#9aa7a0', '#b3a08f'][level] },
      { name: 'bedroom', min: [-4.4, -5], max: [3.5, 0], floor: 'wood', paint: ['#8597a3', '#a39283', '#8b9c8a'][level] },
      { name: 'bathroom', min: [3.5, -5], max: [7, 0], floor: 'tile', paint: '#c4d1cf' },
    ],
    pickups: [{ kind: 'plate', at: pickup }],
  };
}

/** A three-storey block of flats, 14 × 10 m: a switchback stair in the west well
 *  (one flight up each storey), a flat on every floor with a plate in it. */
export const APARTMENT: HousePlan = {
  width: 14, depth: 10, height: 2.8, thick: 0.22, sill: 0.95, lintel: 2.1, doorTop: 2.2,
  ...aptFloor(0, [1, 2.5]),
  upper: [aptFloor(1, [-1, -2.5]), aptFloor(2, [4, 2])],
  stairs: [
    { level: 0, x: -6.3, z: 3.6, w: 1.1, dir: 'z-' },
    { level: 1, x: -5.1, z: -3.6, w: 1.1, dir: 'z+' },
  ],
  roof: 'flat',
  look: { plaster: '#c9b9a3', plinth: '#5a5047', roof: '#5e5c58', trim: '#3b3430' },
};

/** The bungalow in a second coat of paint, so a street of them isn't one house. */
export const HOUSE_1BR_B: HousePlan = { ...HOUSE_1BR, look: { plaster: '#e4ddd0', plinth: '#6d6457', roof: '#57606b', trim: '#46413b' } };
export const HOUSE_2STOREY_B: HousePlan = { ...HOUSE_2STOREY, look: { plaster: '#d7b99a', plinth: '#6b5644', roof: '#8a4330', trim: '#f0ece2' } };

// ── The farm and the port ──

/** The farmhouse: the two-storey plan in whitewash, a red tiled roof, green trim. */
export const FARMHOUSE: HousePlan = { ...HOUSE_2STOREY, look: { plaster: '#c8bfab', plinth: '#6b5644', roof: '#7a2e22', trim: '#3f5a3a' } };

/**
 * A barn, 12 × 10 m: a big open door (no door leaf, like every doorway here) onto a
 * concrete floor, a tack room in the back corner, and a straight flight up the back
 * wall to the hay loft. Up there a hay door opens on the front over the yard (mind
 * the drop) and there's a plate in the straw.
 */
export const BARN: HousePlan = {
  width: 12, depth: 10, height: 3.2, thick: 0.25, sill: 1.2, lintel: 2.2, doorTop: 3.0,
  walls: [
    W([-6, 5], [6, 5], door(6, 3.6)),
    W([-6, -5], [6, -5], door(9.6, 1.2)),
    W([-6, -5], [-6, 5], win(3, 1.0), win(7, 1.0)),
    W([6, -5], [6, 5], win(5, 1.2)),
    W([2.5, -5], [2.5, -1.5]),
    W([2.5, -1.5], [6, -1.5], door(1.75, 1.0)),
  ],
  rooms: [
    { name: 'tack room', min: [2.5, -5], max: [6, -1.5], floor: 'wood', paint: '#8a6a4a' },
    { name: 'barn', min: [-6, -5], max: [6, 5], floor: 'concrete', paint: '#7b5a3e' },
  ],
  pickups: [{ kind: 'plate', at: [-2.5, 2.2] }, { kind: 'plate', at: [4.3, -3.3] }],
  stairs: [{ level: 0, x: -5.4, z: -4.3, w: 1.0, dir: 'x+' }],
  upper: [{
    walls: [
      W([-6, 5], [6, 5], door(6, 2.2)),
      W([-6, -5], [6, -5], win(6, 1.4)),
      W([-6, -5], [-6, 5], win(5, 1.2)),
      W([6, -5], [6, 5], win(5, 1.2)),
    ],
    rooms: [{ name: 'hay loft', min: [-6, -5], max: [6, 5], floor: 'wood', paint: '#7b5a3e' }],
    pickups: [{ kind: 'plate', at: [3, 0.5] }],
  }],
  roof: 'gable', roofRise: 3.2,
  look: { plaster: '#8e3026', plinth: '#4a3b30', roof: '#4c4f52', trim: '#e8e2d4' },
};

/**
 * A dockside warehouse, 24 × 14 m and 6 m to the roof: two roller-door openings on
 * the front, one at the back, a side door, and a strip of high windows you can't
 * reach (light in, no way through). The port fills it with pallet racks.
 */
export const WAREHOUSE: HousePlan = {
  width: 24, depth: 14, height: 6, thick: 0.3, sill: 3.6, lintel: 5.0, doorTop: 4.6,
  walls: [
    W([-12, 7], [12, 7], door(6, 4.4), win(12, 3), door(18, 4.4)),
    W([-12, -7], [12, -7], win(4, 3), door(12, 4.4), win(20, 3)),
    W([-12, -7], [-12, 7], door(4, 1.2), win(10, 3)),
    W([12, -7], [12, 7], win(7, 4)),
  ],
  rooms: [{ name: 'warehouse', min: [-12, -7], max: [12, 7], floor: 'concrete', paint: '#9a968c' }],
  pickups: [{ kind: 'plate', at: [-6, 0.2] }, { kind: 'plate', at: [6.5, -3.2] }],
  roof: 'flat',
  look: { plaster: '#71808c', plinth: '#44494d', roof: '#585d61', trim: '#d0a03a' },
};

/** The harbour master's office: the two-storey plan with a flat roof, white and blue. */
export const PORT_OFFICE: HousePlan = { ...HOUSE_2STOREY, roof: 'flat', look: { plaster: '#e3e1da', plinth: '#4b5157', roof: '#555b60', trim: '#1f5f8b' } };

export const STRUCTURE_PLANS = {
  house: HOUSE_1BR, house_b: HOUSE_1BR_B,
  twostorey: HOUSE_2STOREY, twostorey_b: HOUSE_2STOREY_B,
  shop: SHOP, apartment: APARTMENT,
  farmhouse: FARMHOUSE, barn: BARN, warehouse: WAREHOUSE, portoffice: PORT_OFFICE,
} as const;
export interface StructureSpec { type: keyof typeof STRUCTURE_PLANS; x: number; z: number; rot: Quarter }

export const planOf = (s: StructureSpec): HousePlan => STRUCTURE_PLANS[s.type];

/** Local → world (quarter turns, same sense as three.js rotateY). */
export function toWorld(s: StructureSpec, [x, z]: Vec2): Vec2 {
  const r = ((s.rot % 4) + 4) % 4;
  const [rx, rz] = r === 0 ? [x, z] : r === 1 ? [z, -x] : r === 2 ? [-x, -z] : [-z, x];
  return [s.x + rx, s.z + rz];
}

/** One piece of a wall run: solid wall, a window (sill + lintel) or a doorway. */
export interface WallPiece { kind: 'solid' | 'window' | 'door'; cx: number; cz: number; w: number; d: number; sill?: number }

/** Split every wall run of a plan into pieces, local space. Shared by the colliders
 *  and the renderer so the two can never disagree. */
export function wallPieces(plan: HousePlan, walls: readonly WallRun[] = plan.walls): WallPiece[] {
  const out: WallPiece[] = [];
  for (const run of walls) {
    const alongX = run.from[1] === run.to[1];
    const len = alongX ? run.to[0] - run.from[0] : run.to[1] - run.from[1];
    const piece = (kind: WallPiece['kind'], s: number, e: number, sill?: number) => {
      if (e - s < 1e-3) return;
      // Runs are extended by half a thickness at their ends so corners close.
      const ext = plan.thick / 2;
      const s2 = s === 0 ? s - ext : s, e2 = e === len ? e + ext : e;
      const m2 = (s2 + e2) / 2, l2 = e2 - s2;
      if (alongX) out.push({ kind, cx: run.from[0] + m2, cz: run.from[1], w: l2, d: plan.thick, sill });
      else out.push({ kind, cx: run.from[0], cz: run.from[1] + m2, w: plan.thick, d: l2, sill });
    };
    let cur = 0;
    for (const o of [...run.openings].sort((a, b) => a.at - b.at)) {
      piece('solid', cur, o.at - o.w / 2);
      piece(o.kind, o.at - o.w / 2, o.at + o.w / 2, o.kind === 'window' ? (o.sill ?? plan.sill) : undefined);
      cur = o.at + o.w / 2;
    }
    piece('solid', cur, len);
  }
  return out;
}

/** Collision boxes, world space. Per storey: walls full height, a window only its
 *  sill (you can see, shoot and vault through above it), a doorway nothing. Between
 *  storeys the slab, holed over each stair; the stairs themselves, step by step; the
 *  rails round each stairwell; a flat roof's deck. Anything upstairs floats (`y0`),
 *  so you walk under it downstairs. */
export function structureCover(s: StructureSpec): CoverBox[] {
  const plan = planOf(s);
  const odd = s.rot % 2 !== 0;
  const out: CoverBox[] = [];
  const add = (cx: number, cz: number, w: number, d: number, y0: number, h: number) => {
    const [x, z] = toWorld(s, [cx, cz]);
    const ww = odd ? d : w, dd = odd ? w : d;
    const b: CoverBox = { x: r3(x), z: r3(z), w: r3(ww), d: r3(dd), h: r3(h), kind: 'house' };
    if (y0 > 0.001) b.y0 = r3(y0);
    out.push(b);
  };
  const SH = storeyHeight(plan);
  floorsOf(plan).forEach((fp, k) => {
    const base = k * SH;
    // Upstairs walls stand on the slab (from its underside, so nothing leaks between).
    const foot = k === 0 ? 0 : base - SLAB;
    for (const p of wallPieces(plan, fp.walls)) {
      if (p.kind === 'door') continue;
      add(p.cx, p.cz, p.w, p.d, foot, p.kind === 'window' ? base + (p.sill ?? plan.sill) : base + plan.height);
    }
    if (k > 0) for (const r of slabRects(plan, k)) add((r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2, r.maxX - r.minX, r.maxZ - r.minZ, base - SLAB, base);
  });
  for (const st of plan.stairs ?? []) {
    const base = st.level * SH;
    const { steps, rise } = stairSteps(plan, st);
    steps.forEach((t, i) => add(t.cx, t.cz, t.w, t.d, base, base + (i + 1) * rise));
    for (const r of stairRails(plan, st)) add(r.cx, r.cz, r.w, r.d, base + SH, base + SH + RAIL_H);
  }
  if (plan.roof === 'flat') {
    const top = eavesOf(plan);
    add(0, 0, plan.width, plan.depth, top, top + SLAB);
  }
  return out;
}

/** The loose kit lying inside, world space, with the floor height it lies on. */
export function structurePickups(s: StructureSpec): { kind: 'plate' | 'grenade'; pos: Vec2; y?: number }[] {
  const plan = planOf(s);
  return floorsOf(plan).flatMap((fp, k) => fp.pickups.map((p) => {
    const out: { kind: 'plate' | 'grenade'; pos: Vec2; y?: number } = { kind: p.kind, pos: toWorld(s, p.at) };
    if (k > 0) out.y = r3(levelBase(plan, k));
    return out;
  }));
}

/**
 * If (x,z) is inside a building, the ceiling over a body whose eye is at `eyeY`:
 * the storey the eye is in decides it. null outdoors. The third-person camera uses
 * this to stay under the roof instead of rising through it.
 */
export function ceilingOver(specs: readonly StructureSpec[], x: number, z: number, eyeY: number): number | null {
  for (const s of specs) {
    const plan = planOf(s);
    const f = structureFootprint(s, -plan.thick / 2);
    if (x < f.minX || x > f.maxX || z < f.minZ || z > f.maxZ) continue;
    const n = floorsOf(plan).length, SH = storeyHeight(plan);
    const k = Math.max(0, Math.min(n - 1, Math.floor(eyeY / SH)));
    return k * SH + plan.height;
  }
  return null;
}

/** The ground a building covers (plus `margin`), world space: keep grass, rocks and
 *  trees out of it. */
export function structureFootprint(s: StructureSpec, margin = 0) {
  const plan = planOf(s);
  const hw = plan.width / 2 + margin, hd = plan.depth / 2 + margin;
  const [a, b] = [toWorld(s, [-hw, -hd]), toWorld(s, [hw, hd])];
  return { minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]), minZ: Math.min(a[1], b[1]), maxZ: Math.max(a[1], b[1]) };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
