'use client';
/**
 * Draws a farm laid out by fps/farm.ts: the packed-dirt yard, gravel tracks, the
 * ploughed fields with their crops, the yard fence, and the props (silos, tractor,
 * bales, trough, wind pump, scarecrow). The farmhouse and barn are <House>s; the
 * colliders are already in the mission's cover. Ground is merged into one mesh;
 * everything else is instanced through PropSet and culled around the viewer.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import type { FarmLayout } from '../fps/farm';
import type { Rect } from '../fps/town';
import { PropSet, type PropPlacement } from './props/PropSet';
import { colorFaces, merge, noise3, getPropMaterials, type Geo } from './props/kit';
import { getFarmProps } from './props/farm';

/** A flat patch at height y, coloured per face by `paint(x, z)`. */
function patch(r: Rect, y: number, cell: number, paint: (out: THREE.Color, x: number, z: number) => void): Geo {
  const w = r.maxX - r.minX, d = r.maxZ - r.minZ;
  const g = new THREE.PlaneGeometry(w, d, Math.max(1, Math.round(w / cell)), Math.max(1, Math.round(d / cell)));
  g.rotateX(-Math.PI / 2);
  g.translate((r.minX + r.maxX) / 2, y, (r.minZ + r.maxZ) / 2);
  return colorFaces(g, (out, p) => paint(out, p.x, p.z));
}

const DIRT = new THREE.Color('#7f6446'), DIRT_DARK = new THREE.Color('#5f4a33');
const GRAVEL = new THREE.Color('#8e877a'), GRAVEL_DARK = new THREE.Color('#6e675c');
const SOIL = new THREE.Color('#5d4630'), SOIL_RIDGE = new THREE.Color('#79603f'), STUBBLE = new THREE.Color('#b59e5c');
const WHEAT = new THREE.Color('#bfa255'), LEAF = new THREE.Color('#6f9446');

const m4 = (x: number, y: number, z: number, yaw: number, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(sx, sy, sz));
const hash = (x: number, z: number, s = 0) => { const h = Math.sin(x * 12.9898 + z * 78.233 + s * 37.7) * 43758.5453; return h - Math.floor(h); };

export function FarmScenery({ farm, viewPos, lightFx }: { farm: FarmLayout; viewPos: () => { x: number; z: number }; lightFx?: boolean }) {
  const kit = useMemo(() => getFarmProps(), []);
  const mat = useMemo(() => getPropMaterials().stone, []);

  const ground = useMemo(() => {
    const parts: Geo[] = [];
    parts.push(patch(farm.yard, 0.01, 1.2, (o, x, z) => {
      o.copy(DIRT).lerp(DIRT_DARK, noise3(x * 0.25, 0, z * 0.25) * 0.8).multiplyScalar(0.93 + hash(x, z) * 0.12);
    }));
    for (const t of farm.tracks) parts.push(patch(t, 0.018, 0.8, (o, x, z) => {
      o.copy(GRAVEL).lerp(GRAVEL_DARK, hash(x, z, 1) * 0.7);
      // Wheel ruts down the track.
      const across = (t.maxX - t.minX) > (t.maxZ - t.minZ) ? z - (t.minZ + t.maxZ) / 2 : x - (t.minX + t.maxX) / 2;
      if (Math.abs(Math.abs(across) - 0.8) < 0.3) o.multiplyScalar(0.82);
    }));
    for (const f of farm.fields) {
      const spacing = f.crop === 'cabbage' ? 0.7 : 0.6;
      parts.push(patch(f.rect, 0.014, spacing / 2, (o, x, z) => {
        const v = f.alongX ? z : x;
        const ridge = Math.abs(((v / spacing) % 1 + 1) % 1 - 0.5) < 0.25;
        o.copy(ridge ? SOIL_RIDGE : SOIL).multiplyScalar(0.9 + hash(x, z, 2) * 0.14);
        // Tinted by the crop, so a field still reads gold / green past the crop's draw range.
        if (f.crop === 'stubble') o.lerp(STUBBLE, ridge ? 0.75 : 0.5);
        else if (f.crop === 'wheat') o.lerp(WHEAT, ridge ? 0.7 : 0.45);
        else if (ridge) o.lerp(LEAF, 0.55);
      }));
    }
    return merge(parts);
  }, [farm]);

  const placed = useMemo(() => {
    const by: Record<string, PropPlacement[]> = { silo: [], tractor: [], squarebale: [], roundbale: [], trough: [], windpump: [], scarecrow: [], post: [], rail: [], wheat: [], cabbage: [] };
    for (const p of farm.props) {
      const yaw = (p.rot * Math.PI) / 2;
      switch (p.kind) {
        case 'squarebales': {
          // Fill the box with bales, long side along its longer side.
          const alongX = (p.w ?? 2.4) >= (p.d ?? 1.2);
          const L = alongX ? p.w! : p.d!, W = alongX ? p.d! : p.w!;
          const nl = Math.max(1, Math.round(L / 2.4)), nw = Math.max(1, Math.round(W / 1.2)), nh = Math.max(1, Math.round(p.h! / 0.9));
          for (let i = 0; i < nl; i++) for (let j = 0; j < nw; j++) for (let k = 0; k < nh; k++) {
            const a = -L / 2 + 1.2 + i * 2.4, b = -W / 2 + 0.6 + j * 1.2;
            const [ox, oz] = alongX ? [a, b] : [b, a];
            by.squarebale.push({ variant: 0, matrix: m4(p.x + ox, k * 0.9, p.z + oz, (alongX ? 0 : Math.PI / 2) + (hash(i, j, k) - 0.5) * 0.04) });
          }
          break;
        }
        case 'roundbale': by.roundbale.push({ variant: 0, matrix: m4(p.x, 0, p.z, p.rot ? Math.PI / 2 : 0) }); break;
        case 'tractor': by.tractor.push({ variant: 0, matrix: m4(p.x, 0, p.z, yaw), color: new THREE.Color('#3f7a35') }); break;
        default: by[p.kind].push({ variant: 0, matrix: m4(p.x, 0, p.z, yaw) });
      }
    }
    // Fences: a post every ~2.4 m, rails between.
    for (const f of farm.fences) {
      const alongX = f.from[1] === f.to[1];
      const a = alongX ? f.from[0] : f.from[1], b = alongX ? f.to[0] : f.to[1];
      const len = Math.abs(b - a), n = Math.max(1, Math.round(len / 2.4)), step = (b - a) / n;
      for (let i = 0; i <= n; i++) {
        const v = a + i * step;
        const [x, z] = alongX ? [v, f.from[1]] : [f.from[0], v];
        by.post.push({ variant: 0, matrix: m4(x, 0, z, hash(x, z) * 0.3) });
        if (i < n) {
          const mid = v + step / 2;
          const [mx, mz] = alongX ? [mid, f.from[1]] : [f.from[0], mid];
          by.rail.push({ variant: 0, matrix: m4(mx, 0, mz, alongX ? 0 : Math.PI / 2, Math.abs(step), 1, 1) });
        }
      }
    }
    // Crops in rows.
    for (const f of farm.fields) {
      if (f.crop === 'stubble') continue;
      const spacing = f.crop === 'cabbage' ? 0.7 : 0.6, along = f.crop === 'cabbage' ? 0.55 : 0.42;
      const r = f.rect, list = f.crop === 'cabbage' ? by.cabbage : by.wheat;
      const thin = lightFx ? 2 : 1;
      const [u0, u1, v0, v1] = f.alongX ? [r.minX, r.maxX, r.minZ, r.maxZ] : [r.minZ, r.maxZ, r.minX, r.maxX];
      let row = 0;
      for (let v = v0 + spacing / 2; v < v1; v += spacing, row++) {
        if (row % thin) continue;
        for (let u = u0 + 0.3; u < u1 - 0.2; u += along) {
          const j = (hash(u, v, 3) - 0.5) * 0.12;
          const [x, z] = f.alongX ? [u + j, v] : [v, u + j];
          // Leave the odd gap so the rows aren't a carpet.
          if (hash(x, z, 4) < 0.06) continue;
          const k = 0.85 + hash(x, z, 5) * 0.3;
          list.push({ variant: 0, matrix: m4(x, 0, z, hash(x, z, 6) * 6.28, k, k * (0.9 + hash(x, z, 7) * 0.2), k), color: new THREE.Color(1, 1 - hash(x, z, 8) * 0.12, 1 - hash(x, z, 9) * 0.2) });
        }
      }
    }
    return by;
  }, [farm, lightFx]);

  const far = useMemo(() => ({ viewPos, radius: 180, cell: 12 }), [viewPos]);
  const mid = useMemo(() => ({ viewPos, radius: 90, cell: 8 }), [viewPos]);
  const near = useMemo(() => ({ viewPos, radius: lightFx ? 40 : 60, cell: 5 }), [viewPos, lightFx]);

  return (
    <group>
      <mesh geometry={ground} material={mat} receiveShadow />
      <PropSet variants={[kit.silo]} placements={placed.silo} cull={far} />
      <PropSet variants={[kit.windpump]} placements={placed.windpump} cull={far} />
      <PropSet variants={[kit.tractor]} placements={placed.tractor} cull={mid} />
      <PropSet variants={[kit.squarebale]} placements={placed.squarebale} cull={mid} />
      <PropSet variants={[kit.roundbale]} placements={placed.roundbale} cull={mid} />
      <PropSet variants={[kit.trough]} placements={placed.trough} cull={mid} />
      <PropSet variants={[kit.scarecrow]} placements={placed.scarecrow} cull={mid} />
      <PropSet variants={[kit.post]} placements={placed.post} cull={mid} />
      <PropSet variants={[kit.rail]} placements={placed.rail} cull={mid} />
      <PropSet variants={[kit.wheat]} placements={placed.wheat} cull={near} castShadow={false} />
      <PropSet variants={[kit.cabbage]} placements={placed.cabbage} cull={near} castShadow={false} />
    </group>
  );
}
