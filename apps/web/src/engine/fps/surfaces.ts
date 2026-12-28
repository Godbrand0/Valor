/**
 * What's underfoot at a point: grass, dirt, gravel, asphalt, cobbles, concrete,
 * wood, tile, metal or stone. Footsteps (audio/FpsAudio) change voice with it, for
 * your own feet and for everyone you can hear, so a runner on the container tops
 * rings, one in the barn loft knocks on boards, one on the cobbles clacks.
 *
 * Built once per map from the mission's data, then `at(x, z, feetY)` answers in a
 * few comparisons:
 *   1. inside a building: the floor of the room you're in, on your storey;
 *   2. up on something (feet off the ground): what that box is made of;
 *   3. the ground: the first painted zone that holds the point (town streets and
 *      pavements, the farm yard and fields, the port apron), then the road and the
 *      dirt path, then the map's ground (grass out in the country).
 */
import type { CoverBox } from './FpsSim';
import { floorsOf, planOf, storeyHeight, structureFootprint, type StructureSpec } from './structures';
import type { TownLayout, Rect } from './town';
import type { FarmLayout } from './farm';
import type { PortLayout } from './port';
import { CoverGrid } from './coverGrid';

export type Surface = 'grass' | 'dirt' | 'gravel' | 'asphalt' | 'cobble' | 'concrete' | 'wood' | 'tile' | 'metal' | 'stone';
export const SURFACES: readonly Surface[] = ['grass', 'dirt', 'gravel', 'asphalt', 'cobble', 'concrete', 'wood', 'tile', 'metal', 'stone'];

export interface SurfaceZone { rect: Rect; surface: Surface }

/** What standing on top of a box sounds like. */
const ON_TOP: Partial<Record<NonNullable<CoverBox['kind']>, Surface>> = {
  container: 'metal', stair: 'metal', car: 'metal', truck: 'metal', cabin: 'metal', tractor: 'metal', forklift: 'metal', crane: 'metal', booth: 'metal',
  crate: 'wood', log: 'wood', pallet: 'wood', fence: 'wood', bale: 'grass',
  rock: 'stone', barrier: 'concrete', house: 'concrete', planter: 'concrete', street: 'concrete', silo: 'metal', trough: 'metal', bollard: 'metal',
};

export interface SurfaceSource {
  structures?: readonly StructureSpec[];
  cover?: readonly CoverBox[];
  town?: TownLayout;
  farm?: FarmLayout;
  port?: PortLayout;
  field?: { path: readonly [number, number][]; road?: { z: number; width: number; toX?: number } };
  /** The ground everywhere else (default: grass on an open map, concrete in a compound). */
  ground?: Surface;
}

export class SurfaceMap {
  private zones: SurfaceZone[] = [];
  private grid = new CoverGrid();
  private buildings: { spec: StructureSpec; rect: Rect }[];
  constructor(private src: SurfaceSource) {
    const z = this.zones;
    const add = (rects: readonly Rect[], surface: Surface) => { for (const rect of rects) z.push({ rect, surface }); };
    if (src.town) {
      add(src.town.sidewalks, 'concrete');
      add(src.town.lots.map((l) => l.rect), 'asphalt');
      add(src.town.streets, 'cobble');
    }
    if (src.farm) {
      add(src.farm.tracks, 'gravel');
      add([src.farm.yard], 'dirt');
      add(src.farm.fields.map((f) => f.rect), 'dirt');
    }
    if (src.port) {
      add([src.port.lane], 'asphalt');
      add([src.port.apron], 'concrete');
    }
    this.buildings = (src.structures ?? []).map((spec) => ({ spec, rect: structureFootprint(spec, -0.05) }));
    if (src.cover) this.grid.sync(src.cover);
  }

  /** The surface under a body at (x, z) whose feet are at `feetY`. */
  at(x: number, z: number, feetY = 0): Surface {
    // 1. Indoors: the room's floor on this storey.
    for (const b of this.buildings) {
      const r = b.rect;
      if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
      const plan = planOf(b.spec), floors = floorsOf(plan);
      const k = Math.max(0, Math.min(floors.length - 1, Math.round(feetY / storeyHeight(plan))));
      // Back into the plan's own space (undo the quarter turns).
      const dx = x - b.spec.x, dz = z - b.spec.z, q = ((b.spec.rot % 4) + 4) % 4;
      const [lx, lz] = q === 0 ? [dx, dz] : q === 1 ? [-dz, dx] : q === 2 ? [-dx, -dz] : [dz, -dx];
      // Above the top storey's floor by more than a step: on the stairs (or the roof).
      const room = floors[k].rooms.find((rm) => lx > rm.min[0] && lx < rm.max[0] && lz > rm.min[1] && lz < rm.max[1]);
      return room ? room.floor : 'concrete';
    }
    // 2. Up on something.
    if (feetY > 0.12 && this.src.cover) {
      let best: CoverBox | null = null;
      for (const c of this.grid.rect(x - 0.3, x + 0.3, z - 0.3, z + 0.3)) {
        if (Math.abs(x - c.x) > c.w / 2 + 0.3 || Math.abs(z - c.z) > c.d / 2 + 0.3) continue;
        if (Math.abs(c.h - feetY) > 0.2) continue;
        if (!best || c.h > best.h) best = c;
      }
      if (best) return ON_TOP[best.kind ?? 'crate'] ?? 'concrete';
    }
    // 3. The ground.
    for (const zn of this.zones) {
      const r = zn.rect;
      if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) return zn.surface;
    }
    const f = this.src.field;
    if (f?.road && Math.abs(z - f.road.z) < f.road.width / 2 && (f.road.toX === undefined || x <= f.road.toX)) return 'asphalt';
    if (f && f.path.length > 1 && distToPath(x, z, f.path) < 1.3) return 'dirt';
    return this.src.ground ?? (f ? 'grass' : 'concrete');
  }
}

function distToPath(x: number, z: number, path: readonly [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const [ax, az] = path[i], [bx, bz] = path[i + 1];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)));
  }
  return best;
}
