/**
 * @module scene/outskirts
 * @description The land around the compound: rolling hills, tree lines, a few
 * houses, and grass on the compound floor. Pure layout (heights and placements),
 * no three.js — Outskirts.tsx builds the meshes from this.
 *
 * Why it exists: the floor used to end a metre past the outer wall, so everything
 * above a 4 m wall was bare sky and the level read as a set of grey blocks. Now
 * the ground keeps going and rises into hills you can see over the walls.
 *
 * It is SCENERY ONLY. Nothing here collides, blocks a bullet or moves a spawn —
 * the hills start outside the walls and the grass is ankle-high — so it cannot
 * change how a fight plays out, which matters for the ranked Seasonal Campaign.
 *
 * Layout runs in TILES along Z. In endless (the chain runs toward −Z forever) the
 * terrain is periodic in Z with period TILE, so tiles leapfrog along with the
 * player and every seam matches. An authored op is a closed compound, so its
 * tiles also rise at both ends (`ends`) to wrap it in a bowl of hills.
 */

/** Length of one terrain tile along Z (m). Everything periodic repeats on it. */
export const TILE = 48;
/** Terrain half-width (m): reaches past the fog on every zone. */
export const HALF_W = 84;
/** Hills begin this far from the centre line — just outside the outer walls
 *  (authored ±10, endless ±9.3). Inside it the ground is flat, under the floor. */
export const INNER = 11.5;
/** An authored compound's half-depth; hills start rising past this at its ends. */
export const COMPOUND_HALF_D = 20;
/** Where grass grows: the compound floor's width. */
export const GRASS_HALF_W = 10.6;
/** Sits the flat valley just under the real floor plane so the two never z-fight. */
export const VALLEY_Y = -0.04;

export type OutskirtsStyle = 'ashfall' | 'proving' | 'rift' | 'survival' | 'field';

export interface OutskirtsOpts {
  /** Closed authored compound (rises at the ends) vs the endless corridor. */
  ends: boolean;
  /** Half-width of the flat playable ground (default INNER: the compound). An open
   *  field is far wider, so its hills start further out. */
  inner?: number;
  /** Half-depth of the flat ground before the end hills rise (default COMPOUND_HALF_D). */
  halfD?: number;
  /** Houses on the hillsides (default true; open country has none). */
  houses?: boolean;
  /** Where the flat ground is centred along Z (default 0). An open map isn't
   *  centred on the origin: the hills ring IT, not the origin. */
  centerZ?: number;
  /** Terrain half-width (default HALF_W): a wide open map needs its hills further out. */
  halfW?: number;
  /** Where the flat ground is centred along X (default 0): a map that grew east. */
  centerX?: number;
  /** Coast on this side instead of hills: past the edge the land drops to a seabed
   *  (the scene floods it). */
  sea?: 'east';
}
const innerOf = (o: OutskirtsOpts) => o.inner ?? INNER;
const halfDOf = (o: OutskirtsOpts) => o.halfD ?? COMPOUND_HALF_D;
const cZ = (o: OutskirtsOpts) => o.centerZ ?? 0;
export const cXOf = (o: OutskirtsOpts) => o.centerX ?? 0;
/** The seabed past a coast (m): well under the water the scene lays over it. */
export const SEABED_Y = -3.2;
export const halfWOf = (o: OutskirtsOpts) => o.halfW ?? HALF_W;

const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
const K = (2 * Math.PI) / TILE; // z frequency that repeats exactly once per tile

/**
 * Ground height at world (x,z). Flat (VALLEY_Y) inside the corridor; past INNER it
 * rises over ~24 m into hills 5–11 m high, varied by smooth periodic waves. With
 * `ends`, the same rise also happens past the compound's ends.
 */
export function hillHeight(x: number, z: number, opts: OutskirtsOpts): number {
  const dx = x - cXOf(opts);
  if (opts.sea === 'east' && dx > innerOf(opts) - 1) return SEABED_Y;
  const side = smooth((Math.abs(dx) - innerOf(opts)) / 24);
  const end = opts.ends ? smooth((Math.abs(z - cZ(opts)) - halfDOf(opts)) / 22) : 0;
  const g = Math.max(side, end);
  if (g <= 0) return VALLEY_Y;
  // Integer multiples of K in z keep every term periodic over one TILE.
  const n1 = 0.5 + 0.5 * Math.sin(z * K + x * 0.09) * Math.cos(z * 2 * K - x * 0.05);
  const n2 = Math.sin(z * 3 * K + x * 0.21) * Math.sin(x * 0.13 - z * K);
  const n3 = Math.sin(x * 0.37 + z * 5 * K) * 0.5;
  const h = g ** 1.4 * (5 + 6 * n1) + g * (1.2 * n2 + 0.6 * n3);
  return Math.max(VALLEY_Y, h);
}

/** Deterministic little RNG so every client sees the same land. */
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type TreeKind = 'round' | 'pine' | 'dead';
export interface TreeSpec { x: number; z: number; y: number; scale: number; kind: TreeKind; rot: number }
export interface HouseSpec { x: number; z: number; y: number; rot: number; w: number; d: number }

/** What grows in each zone: leafy + burnt in Ashfall, pines at dusk, dark pines in the Rift. */
const TREE_MIX: Record<OutskirtsStyle, Array<[TreeKind, number]>> = {
  ashfall: [['round', 0.6], ['dead', 0.25], ['pine', 0.15]],
  proving: [['pine', 0.7], ['round', 0.3]],
  rift: [['pine', 0.85], ['dead', 0.15]],
  survival: [['dead', 1]],
  field: [['round', 0.6], ['pine', 0.32], ['dead', 0.08]],
};

function pickKind(style: OutskirtsStyle, r: number): TreeKind {
  let acc = 0;
  for (const [k, w] of TREE_MIX[style]) { acc += w; if (r < acc) return k; }
  return TREE_MIX[style][0][0];
}

/** Is (x,z) on the compound / corridor, where nothing tall may stand? */
function onPlayfield(x: number, z: number, opts: OutskirtsOpts): boolean {
  if (opts.sea === 'east' && x - cXOf(opts) > innerOf(opts) - 1) return true; // the sea
  if (Math.abs(x - cXOf(opts)) < innerOf(opts) + 2.5) return opts.ends ? Math.abs(z - cZ(opts)) < halfDOf(opts) + 3 : true;
  return false;
}

/**
 * Trees for the tile starting at z0 (covering z0 .. z0+TILE). In endless every
 * tile gets the SAME layout (seeded by style only) so seams line up; an authored
 * op seeds per tile since it is never repeated.
 */
export function treesForTile(z0: number, style: OutskirtsStyle, opts: OutskirtsOpts, count = 46): TreeSpec[] {
  const tileIndex = Math.round(z0 / TILE);
  const r = rng((opts.ends ? tileIndex * 7919 : 0) + style.length * 131 + 17);
  const out: TreeSpec[] = [];
  for (let tries = 0; tries < count * 6 && out.length < count; tries++) {
    const side = r() < 0.5 ? -1 : 1;
    // Denser near the compound (where you can see them), thinning toward the fog.
    const inner = innerOf(opts);
    const x = cXOf(opts) + side * (inner + 4 + Math.pow(r(), 1.6) * (halfWOf(opts) - inner - 10));
    const z = z0 + r() * TILE;
    if (onPlayfield(x, z, opts)) continue;
    // Keep clear of each other a little, so the canopy reads as trees, not a hedge.
    if (out.some((t) => Math.abs(t.x - x) < 2.2 && Math.abs(t.z - z) < 2.2)) continue;
    out.push({
      x, z, y: hillHeight(x, z, opts) - 0.1,
      scale: 0.8 + r() * 0.7,
      kind: pickKind(style, r()),
      rot: r() * Math.PI * 2,
    });
  }
  return out;
}

/**
 * A pair of houses per tile, one each side, close enough to the compound that the
 * roofline shows over the wall. They sit on the hillside, sunk to the LOWEST
 * ground under their footprint so no corner hangs in the air.
 */
export function housesForTile(z0: number, opts: OutskirtsOpts): HouseSpec[] {
  if (opts.houses === false) return [];
  const spots: Array<[number, number]> = [[-1, 0.22], [1, 0.68]];
  if (opts.ends && Math.round(z0 / TILE) === 0) spots.push([1, 0.12], [-1, 0.82]);
  return spots.map(([side, f], i) => {
    const w = 5 + (i % 2) * 1.2, d = 4.2 + ((i + 1) % 2) * 0.8;
    const x = side * (INNER + 7.5 + i * 0.6);
    const z = z0 + f * TILE;
    let y = Infinity;
    for (const ox of [-w / 2, w / 2]) for (const oz of [-d / 2, d / 2]) y = Math.min(y, hillHeight(x + ox, z + oz, opts));
    // Facing the compound: the front wall looks toward x = 0.
    return { x, z, y: y - 0.15, rot: side < 0 ? Math.PI / 2 : -Math.PI / 2, w, d };
  });
}

export interface TuftSpec { x: number; z: number; scale: number; rot: number }

/**
 * Grass tufts on the compound floor for one tile. Clumped (tufts gather around a
 * few seeds) because evenly sprinkled grass looks like a pattern, not a field.
 * Tufts are ankle-high and drawn on the floor, so ones that land under a wall or
 * crate are simply hidden inside it — no collider check needed.
 */
export function grassForTile(z0: number, count = 560): TuftSpec[] {
  const r = rng(4242);
  const out: TuftSpec[] = [];
  const clumps: Array<[number, number]> = [];
  for (let i = 0; i < 26; i++) clumps.push([(r() * 2 - 1) * GRASS_HALF_W, r() * TILE]);
  for (let i = 0; i < count; i++) {
    const [cx, cz] = clumps[i % clumps.length];
    const a = r() * Math.PI * 2, d = Math.pow(r(), 0.7) * 3.2;
    const x = Math.max(-GRASS_HALF_W, Math.min(GRASS_HALF_W, cx + Math.cos(a) * d));
    const z = z0 + ((cz + Math.sin(a) * d) % TILE + TILE) % TILE;
    out.push({ x, z, scale: 0.6 + r() * 0.8, rot: r() * Math.PI });
  }
  return out;
}

/** Which tiles (by start z) to keep around a viewer at z. */
export function tilesAround(z: number): number[] {
  const k = Math.floor(z / TILE);
  return [k - 2, k - 1, k, k + 1].map((i) => i * TILE);
}
