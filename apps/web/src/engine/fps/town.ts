/**
 * A modern town: cobbled streets on a grid, pavements, houses (bungalows and
 * two-storey family homes), corner shops and blocks of flats, street lamps, trees in
 * planters, benches, bins, hydrants, bus stops, traffic lights at the crossroads, and
 * cars parked along the kerbs and in the lots behind the flats.
 *
 * `buildTown(origin)` lays one out with its south edge at `origin` and returns
 * everything a map needs: collision boxes, the buildings (as StructureSpecs, drawn
 * by scene/props/House), the plates inside them, the areas to keep grass and
 * scatter off, and the street furniture for scene/TownScenery to draw. Pure data and
 * deterministic, so the server and every client build the same town.
 */
import type { CoverBox } from './FpsSim';
import { STRUCTURE_PLANS, structureCover, structureFootprint, structurePickups, type Quarter, type StructureSpec, type Vec2 } from './structures';

export type Rect = { minX: number; maxX: number; minZ: number; maxZ: number };

/** A thing on the pavement, for the renderer: where, which way it faces. */
export interface StreetProp {
  kind: 'lamp' | 'bench' | 'bin' | 'hydrant' | 'busstop' | 'signal' | 'planter';
  x: number; z: number;
  /** Quarter turns: the side it faces (0 = +z). */
  rot: Quarter;
}

export interface TownLayout {
  area: Rect;
  /** Cobbled carriageways. */
  streets: Rect[];
  /** Raised pavements (drawn kerb-high; walked as floor). */
  sidewalks: Rect[];
  /** Zebra crossings: a rect on the street, stripes running along `alongX`. */
  crossings: { rect: Rect; alongX: boolean }[];
  /** Asphalt car parks with bays painted on. */
  lots: { rect: Rect; bayAlongX: boolean }[];
  structures: StructureSpec[];
  cover: CoverBox[];
  props: StreetProp[];
  pickups: { kind: 'plate' | 'grenade'; pos: Vec2; y?: number }[];
  /** Ground to keep grass, bushes, rocks and trees off. */
  clearings: Rect[];
}

/** Turn a local offset by quarter turns (same sense as structures.toWorld). */
export function turn(r: number, x: number, z: number): Vec2 {
  const q = ((r % 4) + 4) % 4;
  return q === 0 ? [x, z] : q === 1 ? [z, -x] : q === 2 ? [-x, -z] : [-z, x];
}

/** A car as TWO boxes: the body (sill to bonnet) and the cabin on top. `rot` turns
 *  it (0 = nose to +x). One box over the whole car stopped rounds over the bonnet. */
export function carBoxes(x: number, z: number, rot: Quarter = 0): CoverBox[] {
  const odd = rot % 2 === 1;
  return [
    { x, z, w: odd ? 1.9 : 4.4, d: odd ? 4.4 : 1.9, h: 1.0, kind: 'car', rot },
    { x, z, w: odd ? 1.6 : 2.2, d: odd ? 2.2 : 1.6, h: 1.45, kind: 'cabin' },
  ];
}

/** A box truck: lower body, then the cargo box and the cab above it (cab toward +x at rot 0). */
export function truckBoxes(x: number, z: number, rot: Quarter = 0): CoverBox[] {
  const L = 6.2, W = 2.4, odd = rot % 2 === 1;
  const part = (lx: number, w: number, d: number, h: number, kind: CoverBox['kind']): CoverBox => {
    const [ox, oz] = turn(rot, lx, 0);
    return { x: r2(x + ox), z: r2(z + oz), w: odd ? d : w, d: odd ? w : d, h, kind };
  };
  return [
    { ...part(0, L, W, 1.6, 'truck'), rot },
    part(-L * 0.16, L * 0.68, W, 2.6, 'cabin'),
    part(L * 0.37, L * 0.2, W * 0.86, 1.85, 'cabin'),
  ];
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Street and pavement widths (m). */
const MAIN_HALF = 4.5, CROSS_HALF = 4, WALK = 2.5;

/**
 * Lay out the town north (−z) of `southZ`, centred on x = 0, `halfW` wide each side.
 * The main street runs north from the south edge (where the country path comes in);
 * two cross streets run east–west.
 */
export function buildTown(southZ = -146, halfW = 84): TownLayout {
  const r = seeded(7331);
  const z0 = southZ, zN = southZ - 106;           // south and north edges
  const zA = z0 - 29, zB = z0 - 74;                // the two cross streets (centre lines)
  const area: Rect = { minX: -halfW, maxX: halfW, minZ: zN, maxZ: z0 };

  // ── Carriageways ──
  const streets: Rect[] = [
    { minX: -MAIN_HALF, maxX: MAIN_HALF, minZ: zN, maxZ: z0 + 2 },
    { minX: -halfW, maxX: halfW, minZ: zA - CROSS_HALF, maxZ: zA + CROSS_HALF },
    { minX: -halfW, maxX: halfW, minZ: zB - CROSS_HALF, maxZ: zB + CROSS_HALF },
  ];
  // ── Pavements: along both sides of every street, broken at the junctions ──
  const sidewalks: Rect[] = [];
  for (const zc of [zA, zB]) for (const side of [-1, 1]) {
    const zIn = zc + side * CROSS_HALF, zOut = zIn + side * WALK;
    for (const [x0, x1] of [[-halfW, -MAIN_HALF], [MAIN_HALF, halfW]]) {
      sidewalks.push({ minX: x0, maxX: x1, minZ: Math.min(zIn, zOut), maxZ: Math.max(zIn, zOut) });
    }
  }
  const mainSegs: [number, number][] = [
    [zA + CROSS_HALF + WALK, z0],                         // south of street A
    [zB + CROSS_HALF + WALK, zA - CROSS_HALF - WALK],     // between A and B
    [zN, zB - CROSS_HALF - WALK],                         // north of B
  ];
  for (const [a, b] of mainSegs) for (const side of [-1, 1]) {
    const xIn = side * MAIN_HALF, xOut = xIn + side * WALK;
    sidewalks.push({ minX: Math.min(xIn, xOut), maxX: Math.max(xIn, xOut), minZ: a, maxZ: b });
  }
  // ── Zebra crossings on every arm of both junctions ──
  const crossings: TownLayout['crossings'] = [];
  for (const zc of [zA, zB]) {
    for (const s of [-1, 1]) {
      // Across the main street, just outside the junction.
      const zz = zc + s * (CROSS_HALF + 2.2);
      crossings.push({ rect: { minX: -MAIN_HALF, maxX: MAIN_HALF, minZ: zz - 1.5, maxZ: zz + 1.5 }, alongX: false });
      // Across the cross street, either side of the main one.
      const xx = s * (MAIN_HALF + 2.2);
      crossings.push({ rect: { minX: xx - 1.5, maxX: xx + 1.5, minZ: zc - CROSS_HALF, maxZ: zc + CROSS_HALF }, alongX: true });
    }
  }

  // ── Buildings. Door faces local +z: rot 2 = faces −z (north), 0 = +z (south),
  //    1 = +x (east), 3 = −x (west). Each sits 1.5 m back from its pavement. ──
  const depthOf = (type: StructureSpec['type']) => STRUCTURE_PLANS[type].depth;
  const structures: StructureSpec[] = [];
  const row = (types: [StructureSpec['type'], number][], front: number, facing: 'n' | 's') => {
    for (const [type, x] of types) {
      const d = depthOf(type);
      structures.push({ type, x, z: facing === 'n' ? front + d / 2 : front - d / 2, rot: facing === 'n' ? 2 : 0 });
    }
  };
  const aS = zA + CROSS_HALF + WALK + 1.5, aN = zA - CROSS_HALF - WALK - 1.5;
  const bS = zB + CROSS_HALF + WALK + 1.5, bN = zB - CROSS_HALF - WALK - 1.5;
  row([['house', -24], ['shop', -39], ['twostorey', -54], ['house_b', -70], ['twostorey_b', 22], ['house', 38], ['shop', 54], ['twostorey', 70]], aS, 'n');
  row([['apartment', -27], ['twostorey', -46], ['house_b', -63], ['shop', 25], ['apartment', 44], ['house', 62], ['twostorey_b', 77]], aN, 's');
  row([['house', -24], ['twostorey_b', -42], ['house_b', -60], ['twostorey', 24], ['shop', 42], ['house_b', 60], ['house', 76]], bS, 'n');
  row([['apartment', -27], ['shop', -46], ['twostorey', -63], ['house', 26], ['apartment', 44], ['twostorey_b', 62]], bN, 's');
  // Facing the main street.
  const mW = -(MAIN_HALF + WALK + 1.5), mE = MAIN_HALF + WALK + 1.5;
  const onMain = (type: StructureSpec['type'], z: number, west: boolean) => {
    const d = depthOf(type);
    structures.push({ type, x: west ? mW - d / 2 : mE + d / 2, z, rot: west ? 1 : 3 });
  };
  onMain('shop', z0 - 13, true); onMain('house_b', z0 - 13, false);
  onMain('house', (zA + zB) / 2, true); onMain('shop', (zA + zB) / 2, false);
  onMain('twostorey', zN + 12, true); onMain('apartment', zN + 12, false);

  const cover: CoverBox[] = structures.flatMap(structureCover);
  // Plates in every other house, and on every floor of the flats.
  const pickups = structures.flatMap((s, i) => (s.type === 'apartment' || i % 2 === 0 ? structurePickups(s) : []));
  const footprints = structures.map((s) => structureFootprint(s, 0.6));
  const clashes = (x: number, z: number, hw: number, hd: number, gap: number) =>
    footprints.some((f) => x + hw + gap > f.minX && x - hw - gap < f.maxX && z + hd + gap > f.minZ && z - hd - gap < f.maxZ)
    || cover.some((c) => Math.abs(x - c.x) < hw + c.w / 2 + gap && Math.abs(z - c.z) < hd + c.d / 2 + gap);

  // ── Parked cars along the kerbs (none in a junction or on a crossing) ──
  const nearJunction = (x: number, z: number) =>
    [zA, zB].some((zc) => Math.abs(z - zc) < CROSS_HALF + 6 && Math.abs(x) < MAIN_HALF + 6);
  const park = (x: number, z: number, rot: Quarter) => {
    if (nearJunction(x, z)) return;
    const odd = rot % 2 === 1;
    if (clashes(x, z, odd ? 0.95 : 2.2, odd ? 2.2 : 0.95, 0.4)) return;
    cover.push(...(r() < 0.08 ? truckBoxes(x, z, rot) : carBoxes(x, z, rot)));
  };
  for (const zc of [zA, zB]) for (const side of [-1, 1]) {
    for (let x = -halfW + 6; x < halfW - 6; x += 6 + r() * 9) {
      if (r() < 0.35) continue;
      park(r2(x), r2(zc + side * (CROSS_HALF - 1.05)), side < 0 ? 0 : 2);
    }
  }
  for (const side of [-1, 1]) for (let z = z0 - 4; z > zN + 4; z -= 6 + r() * 8) {
    if (r() < 0.35) continue;
    park(r2(side * (MAIN_HALF - 1.05)), r2(z), side < 0 ? 3 : 1);
  }

  // ── Car parks behind the flats on the cross streets ──
  const lots: TownLayout['lots'] = [];
  for (const s of structures) {
    if (s.type !== 'apartment' || s.rot % 2 === 1) continue;
    const back = s.rot === 0 ? s.z - 5 - 1 : s.z + 5 + 1;      // behind the building
    const rect: Rect = { minX: s.x - 7, maxX: s.x + 7, minZ: s.rot === 0 ? back - 7 : back, maxZ: s.rot === 0 ? back : back + 7 };
    lots.push({ rect, bayAlongX: false });
    for (let i = 0; i < 5; i++) {
      if (r() < 0.3) continue;
      const x = rect.minX + 1.6 + i * 2.7, z = (rect.minZ + rect.maxZ) / 2;
      const rot: Quarter = r() < 0.5 ? 1 : 3;
      if (!clashes(x, z, 0.95, 2.2, 0.15)) cover.push(...carBoxes(r2(x), r2(z), rot));
    }
  }

  // ── Street furniture, along the outer edge of every pavement ──
  const props: StreetProp[] = [];
  const furnish = (x: number, z: number, kind: StreetProp['kind'], rot: Quarter, box: [number, number, number] | null, boxKind: CoverBox['kind'] = 'street') => {
    const [hw, hd] = box ? [(rot % 2 ? box[1] : box[0]) / 2, (rot % 2 ? box[0] : box[1]) / 2] : [0.3, 0.3];
    if (clashes(x, z, hw, hd, 0.3)) return false;
    props.push({ kind, x: r2(x), z: r2(z), rot });
    if (box) cover.push({ x: r2(x), z: r2(z), w: r2(hw * 2), d: r2(hd * 2), h: box[2], kind: boxKind });
    return true;
  };
  // Cross streets: lamps every ~18 m on the kerb, trees between them, the odd bench,
  // bin and hydrant at the back of the pavement.
  for (const zc of [zA, zB]) for (const side of [-1, 1]) {
    const kerb = zc + side * (CROSS_HALF + 0.45);
    const back = zc + side * (CROSS_HALF + WALK - 0.45);
    const face: Quarter = side < 0 ? 0 : 2; // toward the street
    let i = 0;
    for (let x = -halfW + 8; x < halfW - 8; x += 9, i++) {
      if (Math.abs(x) < MAIN_HALF + 5) continue;
      if (i % 2 === 0) furnish(x, kerb, 'lamp', face, [0.22, 0.22, 4.6]);
      else furnish(x, kerb, 'planter', face, [0.9, 0.9, 6], 'planter');
      const roll = r();
      if (roll < 0.18) furnish(x + 3, back, 'bench', face, [1.7, 0.55, 0.5]);
      else if (roll < 0.32) furnish(x + 3, back, 'bin', face, [0.5, 0.5, 0.95]);
      else if (roll < 0.4) furnish(x + 2, kerb, 'hydrant', face, [0.3, 0.3, 0.8]);
    }
  }
  // Main street: lamps and trees down both sides.
  for (const side of [-1, 1]) {
    const kerb = side * (MAIN_HALF + 0.45);
    const face: Quarter = side < 0 ? 1 : 3;
    let i = 0;
    for (let z = z0 - 5; z > zN + 5; z -= 9, i++) {
      if ([zA, zB].some((zc) => Math.abs(z - zc) < CROSS_HALF + WALK + 1.5)) continue;
      if (i % 2 === 0) furnish(kerb, z, 'lamp', face, [0.22, 0.22, 4.6]);
      else furnish(kerb, z, 'planter', face, [0.9, 0.9, 6], 'planter');
    }
  }
  // Traffic lights on the four corners of each junction.
  for (const zc of [zA, zB]) for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const rot: Quarter = sx < 0 ? (sz < 0 ? 0 : 1) : (sz < 0 ? 3 : 2);
    furnish(sx * (MAIN_HALF + 0.5), zc + sz * (CROSS_HALF + 0.5), 'signal', rot, [0.22, 0.22, 4.2]);
  }
  // Bus stops: a shelter on each cross street, one on the main street.
  // (The shelter's origin is its back glass, which is all that blocks: you walk in.)
  furnish(-16, zA - CROSS_HALF - WALK + 0.15, 'busstop', 0, [3.6, 0.12, 2.4]);
  furnish(20, zB + CROSS_HALF + WALK - 0.15, 'busstop', 2, [3.6, 0.12, 2.4]);
  furnish(MAIN_HALF + WALK - 0.15, (zA + zB) / 2 + 11, 'busstop', 3, [3.6, 0.12, 2.4]);

  const clearings: Rect[] = [...streets, ...sidewalks, ...lots.map((l) => l.rect), ...structures.map((s) => structureFootprint(s, 0.8))];
  return { area, streets, sidewalks, crossings, lots, structures, cover, props, pickups, clearings };
}
