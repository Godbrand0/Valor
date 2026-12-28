'use client';
/**
 * Draws a town laid out by fps/town.ts: cobbled streets, paved pavements with a kerb,
 * zebra crossings, car parks, and the street furniture (lamps, planters, benches,
 * bins, hydrants, bus shelters, traffic lights). The buildings are <House>s and the
 * parked cars and street trees come through FieldScenery from the cover boxes, so
 * this is only the ground and the furniture.
 *
 * Surfaces use small canvas textures (cobbles, pavers) mapped in world units, so a
 * street of any length tiles seamlessly; everything static is merged into one mesh
 * per material.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import type { TownLayout, Rect } from '../fps/town';
import { PropSet, type PropPlacement } from './props/PropSet';
import { box, merge, type Geo } from './props/kit';
import { getStreetProps, type StreetKind } from './props/street';

/** A seamless cobblestone tile: rows of rounded setts in a running bond. */
function cobbleTexture(): THREE.Texture {
  const S = 256, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3d3a35';
  g.fillRect(0, 0, S, S);
  const rows = 8, cols = 6, rh = S / rows, cw = S / cols;
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let r = 0; r < rows; r++) {
    const off = r % 2 ? cw / 2 : 0;
    for (let k = -1; k <= cols; k++) {
      const x = k * cw + off, y = r * rh;
      const v = 0.78 + rnd() * 0.3, warm = rnd() * 14;
      const base = [118 + warm, 112 + warm * 0.6, 104];
      const grad = g.createRadialGradient(x + cw * 0.45, y + rh * 0.4, 2, x + cw / 2, y + rh / 2, cw * 0.62);
      grad.addColorStop(0, `rgb(${base.map((b) => Math.round(b * v * 1.12)).join(',')})`);
      grad.addColorStop(1, `rgb(${base.map((b) => Math.round(b * v * 0.78)).join(',')})`);
      g.fillStyle = grad;
      const pad = 2.2, rr = 6;
      g.beginPath();
      g.roundRect(x + pad, y + pad, cw - pad * 2, rh - pad * 2, rr);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Pavement: square concrete flags with thin joints and a little staining. */
function paverTexture(): THREE.Texture {
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#8b877f';
  g.fillRect(0, 0, S, S);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const n = 2, s = S / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const v = 172 + Math.round(rnd() * 18);
    g.fillStyle = `rgb(${v},${v - 4},${v - 12})`;
    g.fillRect(i * s + 1.5, j * s + 1.5, s - 3, s - 3);
    for (let k = 0; k < 40; k++) {
      g.fillStyle = `rgba(80,74,66,${rnd() * 0.12})`;
      g.fillRect(i * s + rnd() * s, j * s + rnd() * s, 2 + rnd() * 5, 2 + rnd() * 5);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A flat rect at height y with UVs in world units / `tile`. */
function plane(r: Rect, y: number, tile: number): Geo {
  const w = r.maxX - r.minX, d = r.maxZ - r.minZ;
  const g = new THREE.PlaneGeometry(w, d, 1, 1);
  g.rotateX(-Math.PI / 2);
  g.translate((r.minX + r.maxX) / 2, y, (r.minZ + r.maxZ) / 2);
  const pos = g.attributes.position as THREE.BufferAttribute, uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / tile, pos.getZ(i) / tile);
  return g;
}

/** Pavement height: a kerb you notice, low enough to walk on without a step. */
const KERB = 0.1;

export function TownScenery({ town, viewPos }: { town: TownLayout; viewPos: () => { x: number; z: number } }) {
  const mats = useMemo(() => ({
    cobble: new THREE.MeshLambertMaterial({ map: cobbleTexture() }),
    paver: new THREE.MeshLambertMaterial({ map: paverTexture() }),
    flat: new THREE.MeshLambertMaterial({ vertexColors: true }),
  }), []);

  const geo = useMemo(() => {
    const streets = mergeUV(town.streets.map((r) => plane(r, 0.015, 1.6)));
    const walks = mergeUV(town.sidewalks.map((r) => plane(r, KERB, 1.2)));
    const flat: Geo[] = [];
    // Kerb faces: each pavement as a block from the ground to the top, kerbstone grey.
    for (const r of town.sidewalks) {
      flat.push(box(r.maxX - r.minX, KERB, r.maxZ - r.minZ, (r.minX + r.maxX) / 2, KERB / 2 - 0.002, (r.minZ + r.maxZ) / 2, '#6f6c66', 0.02));
    }
    // Zebra stripes.
    for (const c of town.crossings) {
      const r = c.rect;
      if (c.alongX) {
        for (let z = r.minZ + 0.45; z < r.maxZ - 0.3; z += 0.9) flat.push(box(r.maxX - r.minX, 0.01, 0.45, (r.minX + r.maxX) / 2, 0.024, z, '#e9e6dc', 0.02));
      } else {
        for (let x = r.minX + 0.45; x < r.maxX - 0.3; x += 0.9) flat.push(box(0.45, 0.01, r.maxZ - r.minZ, x, 0.024, (r.minZ + r.maxZ) / 2, '#e9e6dc', 0.02));
      }
    }
    // Car parks: asphalt and white bay lines.
    for (const l of town.lots) {
      const r = l.rect;
      flat.push(box(r.maxX - r.minX, 0.02, r.maxZ - r.minZ, (r.minX + r.maxX) / 2, 0.012, (r.minZ + r.maxZ) / 2, '#3b3c3e', 0.05));
      for (let x = r.minX + 0.25; x <= r.maxX; x += 2.7) flat.push(box(0.1, 0.01, (r.maxZ - r.minZ) * 0.7, x, 0.026, (r.minZ + r.maxZ) / 2, '#d9d6cc', 0));
    }
    return { streets, walks, flat: merge(flat) };
  }, [town]);

  const street = useMemo(() => getStreetProps(), []);
  const placements = useMemo(() => {
    const by: Record<StreetKind, PropPlacement[]> = { lamp: [], planter: [], bench: [], bin: [], hydrant: [], busstop: [], signal: [] };
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    for (const p of town.props) {
      q.setFromAxisAngle(up, (p.rot * Math.PI) / 2);
      // Furniture stands on the pavement.
      by[p.kind].push({ variant: 0, matrix: new THREE.Matrix4().compose(new THREE.Vector3(p.x, KERB, p.z), q, one) });
    }
    return by;
  }, [town]);
  const cull = useMemo(() => ({ viewPos, radius: 120, cell: 10 }), [viewPos]);
  const near = useMemo(() => ({ viewPos, radius: 60, cell: 6 }), [viewPos]);

  return (
    <group>
      <mesh geometry={geo.streets} material={mats.cobble} receiveShadow />
      <mesh geometry={geo.walks} material={mats.paver} receiveShadow />
      <mesh geometry={geo.flat} material={mats.flat} receiveShadow />
      {(Object.keys(placements) as StreetKind[]).map((k) => (
        <PropSet key={k} variants={[street[k]]} placements={placements[k]}
          cull={k === 'lamp' || k === 'signal' || k === 'busstop' || k === 'planter' ? cull : near}
          castShadow={k !== 'hydrant' && k !== 'bin'} />
      ))}
    </group>
  );
}

/** Merge plain planes keeping their UVs (kit.merge is for vertex-coloured props). */
function mergeUV(parts: Geo[]): Geo {
  const n = parts.reduce((a, g) => a + g.attributes.position.count, 0);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  const idx: number[] = [];
  let o = 0;
  for (const g of parts) {
    const c = g.attributes.position.count;
    pos.set(g.attributes.position.array as Float32Array, o * 3);
    nor.set(g.attributes.normal.array as Float32Array, o * 3);
    uv.set(g.attributes.uv.array as Float32Array, o * 2);
    for (const i of g.index!.array) idx.push(i + o);
    o += c;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(idx);
  out.computeBoundingSphere();
  return out;
}
