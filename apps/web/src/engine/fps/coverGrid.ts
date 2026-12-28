/**
 * A broadphase for cover boxes: a uniform grid on the ground plane. A map with a
 * town in it has a couple of thousand boxes, and every ray (a shot, line of sight,
 * the camera) and every body's move used to test all of them. The grid hands back
 * only the boxes near a point, a rect or along a segment, so the cost follows what
 * is around you, not how big the map is.
 *
 * Every query returns a SUPERSET of the boxes it could touch (whole cells), so a
 * caller that runs its exact test over the result gets the same answer as before.
 * Boxes are filed into every cell they overlap, padded by PAD, so a query for a
 * body (radius ≤ PAD) only has to look at the cells its centre line crosses.
 */
import type { CoverBox } from './FpsSim';

const PAD = 1;
const OFF = 4096;

export class CoverGrid {
  private cells = new Map<number, CoverBox[]>();
  private ids = new Map<CoverBox, number>();
  private mark: Uint32Array = new Uint32Array(0);
  private query = 0;
  private builtFrom: readonly CoverBox[] | null = null;
  private builtLen = -1;

  constructor(private readonly cell = 8) {}

  /** (Re)file the boxes if the list changed since last time (it's appended to and
   *  pruned in place by endless; same array, new length). Cheap when unchanged. */
  sync(boxes: readonly CoverBox[]): this {
    if (boxes === this.builtFrom && boxes.length === this.builtLen) return this;
    this.builtFrom = boxes;
    this.builtLen = boxes.length;
    this.cells.clear();
    this.ids.clear();
    this.mark = new Uint32Array(boxes.length);
    this.query = 0;
    boxes.forEach((c, i) => {
      this.ids.set(c, i);
      const i0 = this.ci(c.x - c.w / 2 - PAD), i1 = this.ci(c.x + c.w / 2 + PAD);
      const j0 = this.ci(c.z - c.d / 2 - PAD), j1 = this.ci(c.z + c.d / 2 + PAD);
      for (let a = i0; a <= i1; a++) for (let b = j0; b <= j1; b++) {
        const k = key(a, b);
        const l = this.cells.get(k);
        if (l) l.push(c); else this.cells.set(k, [c]);
      }
    });
    return this;
  }

  private ci(v: number) { return Math.floor(v / this.cell); }

  private begin() {
    if (++this.query >= 0xffffffff) { this.mark.fill(0); this.query = 1; }
  }

  private take(k: number, out: CoverBox[], keep?: (c: CoverBox) => boolean) {
    const l = this.cells.get(k);
    if (!l) return;
    for (const c of l) {
      const id = this.ids.get(c)!;
      if (this.mark[id] === this.query) continue;
      this.mark[id] = this.query;
      if (!keep || keep(c)) out.push(c);
    }
  }

  /** Boxes that may overlap the rect. */
  rect(minX: number, maxX: number, minZ: number, maxZ: number, keep?: (c: CoverBox) => boolean, out: CoverBox[] = []): CoverBox[] {
    this.begin();
    const i0 = this.ci(minX), i1 = this.ci(maxX), j0 = this.ci(minZ), j1 = this.ci(maxZ);
    for (let a = i0; a <= i1; a++) for (let b = j0; b <= j1; b++) this.take(key(a, b), out, keep);
    return out;
  }

  /** Boxes that may lie along the ground track of a segment (x0,z0) → (x1,z1),
   *  within PAD of it. A 2D DDA through the cells it crosses. */
  segment(x0: number, z0: number, x1: number, z1: number, keep?: (c: CoverBox) => boolean, out: CoverBox[] = []): CoverBox[] {
    this.begin();
    let i = this.ci(x0), j = this.ci(z0);
    const ie = this.ci(x1), je = this.ci(z1);
    const dx = x1 - x0, dz = z1 - z0;
    const si = dx > 0 ? 1 : -1, sj = dz > 0 ? 1 : -1;
    const tdx = dx !== 0 ? Math.abs(this.cell / dx) : Infinity, tdz = dz !== 0 ? Math.abs(this.cell / dz) : Infinity;
    let tx = dx !== 0 ? ((dx > 0 ? (i + 1) * this.cell : i * this.cell) - x0) / dx : Infinity;
    let tz = dz !== 0 ? ((dz > 0 ? (j + 1) * this.cell : j * this.cell) - z0) / dz : Infinity;
    this.take(key(i, j), out, keep);
    for (let n = 0; n < 4096 && (i !== ie || j !== je); n++) {
      if (tx < tz) { i += si; tx += tdx; } else { j += sj; tz += tdz; }
      this.take(key(i, j), out, keep);
    }
    return out;
  }

  /** Boxes a 3D ray (unit `dir`) could hit within `maxT`. */
  ray(o: readonly number[], dir: readonly number[], maxT: number, keep?: (c: CoverBox) => boolean, out: CoverBox[] = []): CoverBox[] {
    return this.segment(o[0], o[2], o[0] + dir[0] * maxT, o[2] + dir[2] * maxT, keep, out);
  }
}

function key(i: number, j: number) { return (i + OFF) * 8192 + (j + OFF); }
