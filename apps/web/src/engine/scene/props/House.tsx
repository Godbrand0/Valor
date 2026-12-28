'use client';
/**
 * A walk-in building, drawn from its plan (fps/structures.ts) — the same plan the
 * sim takes its collision boxes from, so what you see is what stops you.
 *
 * Drop `<House spec={...} />` into any scene: it places and turns itself from the
 * spec. Each plan is built once per session into ONE merged mesh (every storey's
 * walls, window and door frames, floors, the slabs between storeys with their
 * ceilings, the stairs and their rails, and a gabled or flat roof), so a house is a
 * single draw call however many rooms and floors it has.
 *
 * Walls are painted per FACE: a face looking into a room takes that room's paint,
 * a face looking outside is the plan's exterior plaster, with a plinth at the foot.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  RAIL_H, SLAB, eavesOf, floorHoles, floorsOf, planOf, slabRects, stairRails, stairSteps, storeyHeight, subtractAll, wallPieces,
  type HousePlan, type Look, type RoomPlan, type StructureSpec, type WallPiece,
} from '../../fps/structures';
import { box, colorFaces, getPropMaterials, merge, noise3, rng, smooth, type Geo } from './kit';

const DEFAULT_LOOK: Look = { plaster: '#d3c4a4', plinth: '#7d705e', roof: '#9b4a33', trim: '#5b4431' };
const GRIME = new THREE.Color('#8f8370');
const CEILING = new THREE.Color('#d6cdbd');
const TILE_A = new THREE.Color('#dfe5e4'), TILE_B = new THREE.Color('#a9bcbd');
const WOOD = new THREE.Color('#9a6f45'), WOOD_DARK = new THREE.Color('#77522f');
const CONCRETE = new THREE.Color('#a8a49b');

function roomAt(rooms: readonly RoomPlan[], x: number, z: number) {
  return rooms.find((r) => x > r.min[0] && x < r.max[0] && z > r.min[1] && z < r.max[1]);
}

/** What a wall face looks onto: a room's paint, or the outside. */
type Side = { room: RoomPlan | null };

/** Colour a wall box: each long face takes its side's colour (a room's paint, or
 *  exterior plaster with a little weathering); ends and tops are plaster. Decided per
 *  box, not per triangle, so big faces read as one clean colour. */
function paintWall(geo: Geo, alongX: boolean, sides: [Side, Side], seed: number, plaster: THREE.Color): Geo {
  return colorFaces(geo, (out, p, n) => {
    const across = alongX ? n.z : n.x;
    if (Math.abs(across) < 0.9) { out.copy(plaster).multiplyScalar(0.9); return; }
    const side = sides[across < 0 ? 0 : 1];
    if (side.room) out.set(side.room.paint);
    else out.copy(plaster).lerp(GRIME, smooth(0.6, 0.9, noise3(p.x * 0.35, p.y * 0.9, p.z * 0.35 + seed)) * 0.22);
  });
}

/** Cut a wall piece where the rooms on either side change (a long wall can run
 *  past two rooms), so every box has one room per side. */
function cutPiece(p: WallPiece, rooms: readonly RoomPlan[]): WallPiece[] {
  const alongX = p.w > p.d;
  const lo = alongX ? p.cx - p.w / 2 : p.cz - p.d / 2, hi = alongX ? p.cx + p.w / 2 : p.cz + p.d / 2;
  const cuts = new Set<number>();
  for (const r of rooms) for (const v of alongX ? [r.min[0], r.max[0]] : [r.min[1], r.max[1]]) if (v > lo + 0.05 && v < hi - 0.05) cuts.add(v);
  const edges = [lo, ...[...cuts].sort((m, n) => m - n), hi];
  return edges.slice(1).map((e, i) => {
    const s = edges[i], c = (s + e) / 2;
    return alongX ? { ...p, cx: c, w: e - s } : { ...p, cz: c, d: e - s };
  });
}

/** A floor plane over a rect: boards, tiles or bare concrete, patterned in world
 *  units so neighbouring pieces line up. */
function floorPlane(r: { minX: number; maxX: number; minZ: number; maxZ: number }, kind: RoomPlan['floor'], y: number): Geo {
  const w = r.maxX - r.minX, d = r.maxZ - r.minZ;
  const tile = kind === 'tile';
  const g = new THREE.PlaneGeometry(w, d, Math.max(1, Math.ceil(w / (tile ? 0.4 : 0.9))), Math.max(1, Math.ceil(d / (tile ? 0.4 : 0.18))));
  g.rotateX(-Math.PI / 2);
  g.translate((r.minX + r.maxX) / 2, y, (r.minZ + r.maxZ) / 2);
  const rr = rng(Math.round(r.minX * 31 + r.minZ * 17 + y * 7));
  return colorFaces(g, (out, p) => {
    if (tile) {
      const checker = (Math.floor((p.x + 50) / 0.4) + Math.floor((p.z + 50) / 0.4)) % 2;
      out.copy(checker ? TILE_A : TILE_B);
    } else if (kind === 'concrete') {
      out.copy(CONCRETE).multiplyScalar(0.9 + noise3(p.x * 0.6, y, p.z * 0.6) * 0.12);
    } else {
      const board = Math.floor((p.z + 50) / 0.18);
      const shift = (board % 3) * 0.3;
      const seam = Math.floor((p.x + 50 + shift) / 0.9);
      out.copy(WOOD).lerp(WOOD_DARK, ((board * 7 + seam * 13) % 5) / 6);
    }
    out.multiplyScalar(0.93 + rr() * 0.06);
  });
}

/** One plan → one merged geometry, local space (door wall facing +z). */
function buildHouse(plan: HousePlan): Geo {
  const parts: Geo[] = [];
  const look = plan.look ?? DEFAULT_LOOK;
  const PLASTER = new THREE.Color(look.plaster), PLINTH = new THREE.Color(look.plinth);
  const ROOF = new THREE.Color(look.roof), ROOF_DARK = new THREE.Color(look.roof).multiplyScalar(0.7);
  const TRIM = look.trim;
  const H = plan.height, T = plan.thick, SH = storeyHeight(plan);
  const hw = plan.width / 2, hd = plan.depth / 2;

  floorsOf(plan).forEach((fp, k) => {
    const base = k * SH;
    const sidesOf = (q: WallPiece, alongX: boolean): [Side, Side] => {
      const probe = T / 2 + 0.3;
      const at = (sgn: number) => (alongX ? roomAt(fp.rooms, q.cx, q.cz + sgn * probe) : roomAt(fp.rooms, q.cx + sgn * probe, q.cz)) ?? null;
      return [{ room: at(-1) }, { room: at(1) }];
    };
    /** A wall box over `q`'s run, from y0 to y1 (storey-relative), with a baseboard
     *  (or, on the ground, an outside plinth) along each face that reaches the floor. */
    const wallBox = (q: WallPiece, alongX: boolean, y0: number, y1: number) => {
      const len = alongX ? q.w : q.d, h = y1 - y0;
      const g = new THREE.BoxGeometry(alongX ? len : T, h, alongX ? T : len);
      g.translate(q.cx, base + (y0 + y1) / 2, q.cz);
      const sides = sidesOf(q, alongX);
      parts.push(paintWall(g, alongX, sides, parts.length + 1, PLASTER));
      if (y0 > 0.01) return;
      sides.forEach((sd, i) => {
        if (!sd.room && k > 0) return;
        const sgn = i === 0 ? -1 : 1;
        const bh = sd.room ? 0.11 : 0.36;
        const color = sd.room ? new THREE.Color(sd.room.paint).multiplyScalar(0.55) : PLINTH;
        const off = sgn * (T / 2 + 0.012);
        parts.push(alongX ? box(len, bh, 0.024, q.cx, base + bh / 2, q.cz + off, color, 0.02) : box(0.024, bh, len, q.cx + off, base + bh / 2, q.cz, color, 0.02));
      });
    };
    for (const p of wallPieces(plan, fp.walls)) {
      const alongX = p.w > p.d;
      const len = alongX ? p.w : p.d;
      const span = (y0: number, y1: number) => { for (const q of cutPiece(p, fp.rooms)) wallBox(q, alongX, y0, y1); };
      if (p.kind === 'solid') { span(0, H); continue; }
      const sill = p.sill ?? plan.sill;
      const top = p.kind === 'window' ? plan.lintel : plan.doorTop;
      if (p.kind === 'window') span(0, sill);
      span(top, H);
      // Frame round the opening, standing proud of both faces.
      const bottom = p.kind === 'window' ? sill : 0;
      const fT = T + 0.06, post = 0.08;
      const frame = (w: number, h: number, y: number, off: number) => {
        parts.push(alongX ? box(w, h, fT, p.cx + off, base + y, p.cz, TRIM, 0.06) : box(fT, h, w, p.cx, base + y, p.cz + off, TRIM, 0.06));
      };
      frame(post, top - bottom, (top + bottom) / 2, -len / 2 + post / 2);
      frame(post, top - bottom, (top + bottom) / 2, len / 2 - post / 2);
      frame(len, post, top - post / 2, 0);
      if (p.kind === 'window') {
        parts.push(alongX ? box(len + 0.12, 0.05, T + 0.16, p.cx, base + sill + 0.025, p.cz, '#cfc4ad', 0.03) : box(T + 0.16, 0.05, len + 0.12, p.cx, base + sill + 0.025, p.cz, '#cfc4ad', 0.03));
        // A mullion splits a wide shopfront pane.
        if (len > 2.4) frame(post, top - bottom, (top + bottom) / 2, 0);
      }
    }
    // Floors, room by room, with the stairwell cut out.
    const holes = floorHoles(plan, k);
    for (const rm of fp.rooms) {
      const rect = { minX: rm.min[0], maxX: rm.max[0], minZ: rm.min[1], maxZ: rm.max[1] };
      for (const r of subtractAll(rect, holes)) parts.push(floorPlane(r, rm.floor, base + 0.03));
    }
    // The slab under this storey: ceiling below, a plaster band outside.
    if (k > 0) {
      for (const r of slabRects(plan, k)) {
        const g = new THREE.BoxGeometry(r.maxX - r.minX, SLAB, r.maxZ - r.minZ);
        g.translate((r.minX + r.maxX) / 2, base - SLAB / 2, (r.minZ + r.maxZ) / 2);
        parts.push(colorFaces(g, (out, _p, n) => {
          if (n.y < -0.9) out.copy(CEILING);
          else out.copy(PLASTER).multiplyScalar(0.8);
        }));
      }
      // A string course round the outside where the floors meet.
      for (const sgn of [-1, 1]) {
        parts.push(box(plan.width + 0.12, 0.14, 0.06, 0, base - 0.05, sgn * (hd + 0.03), TRIM, 0.03));
        parts.push(box(0.06, 0.14, plan.depth + 0.12, sgn * (hw + 0.03), base - 0.05, 0, TRIM, 0.03));
      }
    }
  });

  // Stairs: solid treads with a darker riser, and a rail round the hole above.
  for (const st of plan.stairs ?? []) {
    const base = st.level * SH;
    const { steps, rise } = stairSteps(plan, st);
    steps.forEach((t, i) => {
      const h = (i + 1) * rise;
      const g = new THREE.BoxGeometry(t.w, h, t.d);
      g.translate(t.cx, base + h / 2, t.cz);
      parts.push(colorFaces(g, (out, _p, n) => {
        if (n.y > 0.9) out.copy(WOOD).multiplyScalar(1.05);
        else out.copy(PLASTER).multiplyScalar(0.78);
      }));
    });
    for (const r of stairRails(plan, st)) {
      const y = base + SH;
      parts.push(box(r.w, 0.06, r.d, r.cx, y + RAIL_H - 0.03, r.cz, TRIM, 0.03));
      const along = r.w > r.d, len = along ? r.w : r.d, n = Math.max(2, Math.round(len / 0.12));
      for (let i = 0; i <= n; i++) {
        const o = -len / 2 + (len * i) / n;
        parts.push(box(0.03, RAIL_H, 0.03, r.cx + (along ? o : 0), y + RAIL_H / 2, r.cz + (along ? 0 : o), TRIM, 0));
      }
    }
  }

  // The slab the house stands on, a little proud of the walls.
  parts.push(box(plan.width + 0.7, 0.14, plan.depth + 0.7, 0, -0.05, 0, '#8d877b', 0.05));
  // A step at each outside doorway on the ground floor.
  for (const p of wallPieces(plan)) {
    if (p.kind !== 'door') continue;
    const onFront = Math.abs(p.cz - hd) < 0.01, onBack = Math.abs(p.cz + hd) < 0.01;
    const onSide = Math.abs(Math.abs(p.cx) - hw) < 0.01;
    if (!onFront && !onBack && !onSide) continue; // an inside doorway
    const out = onFront ? [0, 1] : onBack ? [0, -1] : [Math.sign(p.cx), 0];
    parts.push(box(onSide ? 0.6 : p.w + 0.4, 0.12, onSide ? p.d + 0.4 : 0.6, p.cx + out[0] * 0.55, 0.06, p.cz + out[1] * 0.55, '#a39d90', 0.05));
  }

  const E = eavesOf(plan);
  if (plan.roof === 'flat') {
    // A deck with the ceiling under it, a parapet round the edge and a coping on top.
    const g = new THREE.BoxGeometry(plan.width, SLAB, plan.depth);
    g.translate(0, E + SLAB / 2, 0);
    parts.push(colorFaces(g, (out, _p, n) => {
      if (n.y < -0.9) out.copy(CEILING);
      else if (n.y > 0.9) out.copy(ROOF);
      else out.copy(PLASTER).multiplyScalar(0.85);
    }));
    const ph = 0.7, pt = 0.2;
    for (const sgn of [-1, 1]) {
      parts.push(paintWall(new THREE.BoxGeometry(plan.width + T, ph, pt).translate(0, E + SLAB + ph / 2, sgn * (hd - pt / 2 + T / 2)), true, [{ room: null }, { room: null }], 3, PLASTER));
      parts.push(paintWall(new THREE.BoxGeometry(pt, ph, plan.depth + T).translate(sgn * (hw - pt / 2 + T / 2), E + SLAB + ph / 2, 0), false, [{ room: null }, { room: null }], 5, PLASTER));
      parts.push(box(plan.width + T + 0.12, 0.08, pt + 0.12, 0, E + SLAB + ph + 0.04, sgn * (hd - pt / 2 + T / 2), TRIM, 0.03));
      parts.push(box(pt + 0.12, 0.08, plan.depth + T + 0.12, sgn * (hw - pt / 2 + T / 2), E + SLAB + ph + 0.04, 0, TRIM, 0.03));
    }
    // Rooftop clutter: a vent box and an aircon unit.
    parts.push(box(1.1, 0.7, 0.8, hw * 0.45, E + SLAB + 0.35, -hd * 0.4, '#8c8b86', 0.05));
    parts.push(box(0.9, 0.55, 0.6, -hw * 0.3, E + SLAB + 0.28, hd * 0.35, '#b9bcbc', 0.04));
    return merge(parts);
  }
  // Gabled roof: a prism over the long axis. Its underside is the top ceiling.
  const over = 0.45, rise = plan.roofRise ?? 1.7, len = plan.width + 0.6;
  const s = new THREE.Shape();
  s.moveTo(-hd - over, 0); s.lineTo(hd + over, 0); s.lineTo(0, rise); s.closePath();
  const roof = new THREE.ExtrudeGeometry(s, { depth: len, bevelEnabled: false, steps: 6 });
  roof.translate(0, 0, -len / 2);
  roof.rotateY(Math.PI / 2);
  roof.translate(0, E, 0);
  const rr = rng(77);
  parts.push(colorFaces(roof, (out, p, n) => {
    if (n.y < -0.9) { out.copy(CEILING); return; }               // the ceiling
    if (Math.abs(n.x) > 0.9) { out.copy(PLASTER).multiplyScalar(0.92); return; } // gable ends
    const row = Math.floor((p.y - E) / 0.22);
    out.copy(ROOF).lerp(ROOF_DARK, (row % 2) * 0.35 + rr() * 0.15);
  }));
  // Ridge cap and fascia boards along the eaves.
  parts.push(box(len + 0.04, 0.12, 0.22, 0, E + rise + 0.02, 0, ROOF_DARK, 0.05));
  for (const side of [-1, 1]) parts.push(box(len, 0.16, 0.06, 0, E - 0.06, side * (hd + over), TRIM, 0.05));
  return merge(parts);
}

const BUILT = new Map<HousePlan, Geo>();
/** The merged geometry for a plan (built once, shared by every copy). */
export function houseGeometry(plan: HousePlan): Geo {
  let g = BUILT.get(plan);
  if (!g) { g = buildHouse(plan); BUILT.set(plan, g); }
  return g;
}

export function House({ spec, viewPos, cullAt = 170 }: {
  spec: StructureSpec;
  /** With a viewer position, a house further than `cullAt` m isn't drawn (a town of
   *  them shouldn't all render from across the map). */
  viewPos?: () => { x: number; z: number };
  cullAt?: number;
}) {
  const geometry = useMemo(() => houseGeometry(planOf(spec)), [spec]);
  const material = getPropMaterials().stone;
  const ref = useRef<THREE.Group>(null);
  const tick = useRef(0);
  useFrame((_, dt) => {
    if (!viewPos || !ref.current) return;
    tick.current -= dt;
    if (tick.current > 0) return;
    tick.current = 0.4;
    const v = viewPos();
    ref.current.visible = (v.x - spec.x) ** 2 + (v.z - spec.z) ** 2 < cullAt * cullAt;
  });
  return (
    <group ref={ref} position={[spec.x, 0, spec.z]} rotation={[0, (spec.rot * Math.PI) / 2, 0]}>
      <mesh geometry={geometry} material={material} castShadow receiveShadow />
    </group>
  );
}
