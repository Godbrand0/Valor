'use client';
/**
 * Open-country scenery for a `terrain: 'field'` op (campaign op 16 onward).
 *
 * Everything the player SEES in the open field: painted grass ground with the dirt
 * path and the road, swaying grass, tall clumps and wildflowers, and the solid
 * scenery the mission's cover boxes stand for.
 *
 * The solid scenery is reusable props (scene/props): trees, pines, boulders, logs,
 * sedans, the box truck and barriers, each built once per session and placed from the
 * cover list by fieldPlacements, with bushes and stones strewn around them. PropSet
 * draws each prop variant as one instanced mesh and only uploads the ones near the
 * viewer, so a bigger map costs the same draw calls.
 *
 * Collision is NOT here: the cover boxes in the mission data are the colliders
 * (bullets, bodies, the climb), and the props are built to sit on them. The hills
 * and trees past the map's edge are Outskirts.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CoverBox } from '../fps';
import {
  PropSet, fieldPlacements, distToPath, propWind,
  getBroadleaves, getPines, getBushes, getBoulders, getPebbles, getLogs, getBarriers, getSedans, getTrucks,
} from './props';

type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number };

/** Deterministic RNG + smooth value noise: every client sees the same field. */
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2(x: number, z: number): number {
  const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return h - Math.floor(h);
}
function noise(x: number, z: number): number {
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x: number, z: number) => noise(x, z) * 0.55 + noise(x * 2.1, z * 2.1) * 0.3 + noise(x * 4.3, z * 4.3) * 0.15;

const smooth = (e0: number, e1: number, x: number) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/** Paint a geometry one colour (vertex colours), non-indexed so parts merge cleanly. */
function paint(geo: THREE.BufferGeometry, hex: string | THREE.Color, jitter = 0, seed = 1): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const base = typeof hex === 'string' ? new THREE.Color(hex) : hex;
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const r = rng(seed);
  for (let i = 0; i < n; i += 3) {
    const k = 1 + (r() - 0.5) * jitter;
    for (let j = 0; j < 3 && i + j < n; j++) {
      col[(i + j) * 3] = base.r * k; col[(i + j) * 3 + 1] = base.g * k; col[(i + j) * 3 + 2] = base.b * k;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

// ── Ground ──────────────────────────────────────────────────────────────────
const GRASS_A = new THREE.Color('#5f8236'), GRASS_B = new THREE.Color('#79963f'), DRY = new THREE.Color('#a39a58');
const DIRT = new THREE.Color('#8a6e4a'), DIRT_DARK = new THREE.Color('#6b5236'), GRAVEL = new THREE.Color('#8b8778');

function groundGeometry(b: Bounds, path: readonly [number, number][], road?: Road, sea?: 'east') {
  const pad = 4; // a little under the foot of the hills (Outskirts) on every side
  // (On a coast the land stops at the edge: the quay, then the water.)
  const x0 = b.minX - pad, x1 = sea === 'east' ? b.maxX : b.maxX + pad;
  const w = x1 - x0, d = b.maxZ - b.minZ + pad * 2;
  const g = new THREE.PlaneGeometry(w, d, Math.round(w / 1.0), Math.round(d / 1.0));
  g.rotateX(-Math.PI / 2);
  g.translate((x0 + x1) / 2, 0, (b.minZ + b.maxZ) / 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color(), t = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    // Two greens in broad drifts, sun-dried patches, and fine speckle so it isn't flat.
    c.copy(GRASS_A).lerp(GRASS_B, fbm(x * 0.09, z * 0.09));
    c.lerp(DRY, smooth(0.62, 0.82, fbm(x * 0.05 + 40, z * 0.05)) * 0.55);
    c.multiplyScalar(0.92 + hash2(x * 3.1, z * 3.1) * 0.12);
    // The dirt path: a worn centre, grassy shoulders, a little wander in its width.
    const pd = distToPath(x, z, path);
    const half = 0.85 + noise(x * 0.3, z * 0.3) * 0.5;
    const onPath = 1 - smooth(half, half + 0.9, pd);
    if (onPath > 0) { t.copy(DIRT).lerp(DIRT_DARK, noise(x * 1.7, z * 1.7)); c.lerp(t, onPath * 0.92); }
    // Gravel shoulders either side of the road (the asphalt is its own mesh on top).
    if (road && x < (road.toX ?? Infinity) + 1) {
      const rd = Math.abs(z - road.z) - road.width / 2;
      const sh = 1 - smooth(0.2, 1.6, rd);
      if (sh > 0) c.lerp(GRAVEL, sh * 0.85);
    }
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

type Road = { z: number; width: number; toX?: number };
function roadGeometry(b: Bounds, road: Road) {
  const x0 = b.minX - 4, x1 = road.toX ?? b.maxX + 4, len = x1 - x0;
  const asphalt = new THREE.PlaneGeometry(len, road.width, Math.round(len / 1.5), 4);
  asphalt.rotateX(-Math.PI / 2); asphalt.translate((x0 + x1) / 2, 0.012, road.z);
  const pos = asphalt.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    // Dark, patched, worn tarmac (it reads much lighter than this under a bright sun).
    const k = 0.085 + fbm(x * 0.4, z * 0.8) * 0.045 + (noise(x * 0.12, 3) > 0.7 ? 0.025 : 0);
    col[i * 3] = k; col[i * 3 + 1] = k * 1.01; col[i * 3 + 2] = k * 1.05;
  }
  asphalt.setAttribute('color', new THREE.BufferAttribute(col, 3));
  asphalt.deleteAttribute('uv');
  const parts: THREE.BufferGeometry[] = [asphalt.toNonIndexed()];
  // Dashed yellow centre line, solid white edge lines.
  for (let x = x0 + 1; x < x1 - 2; x += 5) {
    const dash = new THREE.PlaneGeometry(2.6, 0.14); dash.rotateX(-Math.PI / 2); dash.translate(x + 1.3, 0.016, road.z);
    parts.push(paint(dash, '#d8b23c'));
  }
  for (const side of [-1, 1]) {
    const edge = new THREE.PlaneGeometry(len, 0.12); edge.rotateX(-Math.PI / 2); edge.translate((x0 + x1) / 2, 0.016, road.z + side * (road.width / 2 - 0.3));
    parts.push(paint(edge, '#d9d6cc'));
  }
  const g = mergeGeometries(parts);
  g.computeVertexNormals();
  return g;
}

// ── Grass ────────────────────────────────────────────────────────────────────
function tuftGeometry(blades: number, height: number, base: string, tip: string): THREE.BufferGeometry {
  const b = new THREE.Color(base), t = new THREE.Color(tip);
  const pos: number[] = [], col: number[] = [];
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI + 0.3, lean = 0.07 * (i - (blades - 1) / 2);
    const cx = Math.cos(a) * 0.05, cz = Math.sin(a) * 0.05, h = height * (0.8 + (i % 3) * 0.12);
    pos.push(-cx, 0, -cz, cx, 0, cz, lean, h, lean * 0.5);
    col.push(b.r, b.g, b.b, b.r, b.g, b.b, t.r, t.g, t.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Lambert + a wind sway in the vertex shader: the tip moves, the root stays put. */
function swayMaterial(uTime: { value: number }, amp: number): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 wp = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          float gust = sin(uTime * 1.7 + wp.x * 0.31 + wp.z * 0.23) + 0.5 * sin(uTime * 3.1 + wp.x * 0.9);
          transformed.x += gust * ${amp.toFixed(3)} * position.y;
          transformed.z += gust * ${(amp * 0.5).toFixed(3)} * position.y;
        #endif`);
  };
  m.customProgramCacheKey = () => `sway${amp}`;
  return m;
}

/** Grass grows in a window of CELL-sized squares around the viewer (WINDOW cells each
 *  way), re-laid as they cross into a new cell. Every cell's grass is seeded by the
 *  cell, so walking back somewhere shows the same tufts. */
const CELL = 8, WINDOW = 4;
const NO_CLEARINGS: readonly Bounds[] = [];

export function FieldScenery({ cover, bounds, path, road, sea, minimal, lightFx, viewPos, clearings = NO_CLEARINGS }: {
  /** Where the viewer is (the grass window follows it). */
  viewPos: () => { x: number; z: number };
  cover: readonly CoverBox[];
  bounds: Bounds;
  path: readonly [number, number][];
  road?: Road;
  /** The side that's coast (no land past the edge). */
  sea?: 'east';
  /** Lowest tier: no grass or flowers. */
  minimal: boolean;
  /** Phones / light tier: a lighter lawn. */
  lightFx: boolean;
  /** Ground left bare: no grass, bushes or stones (the floor of a house). */
  clearings?: readonly Bounds[];
}) {
  const uTime = useRef({ value: 0 });
  useFrame((_, dt) => { uTime.current.value += dt; propWind.value += dt; });

  // The solid scenery: reusable props (scene/props) standing on the cover boxes, plus
  // bushes and stones strewn around them. Built once per session, placed per map.
  const kit = useMemo(() => ({
    broadleaves: getBroadleaves(), pines: getPines(), bushes: getBushes(), boulders: getBoulders(),
    pebbles: getPebbles(), logs: getLogs(), barriers: getBarriers(), sedans: getSedans(), trucks: getTrucks(),
  }), []);
  const props = useMemo(() => fieldPlacements(cover, bounds, path, road, {
    broadleaves: kit.broadleaves.length, pines: kit.pines.length, bushes: kit.bushes.length,
    boulders: kit.boulders.length, pebbles: kit.pebbles.length, logs: kit.logs.length,
  }, minimal ? 'minimal' : lightFx ? 'light' : 'full', clearings), [cover, bounds, path, road, kit, minimal, lightFx, clearings]);
  // Big things are drawn out to the fog; small clutter only near you.
  const far = useMemo(() => ({ viewPos, radius: 175, cell: 12 }), [viewPos]);
  const near = useMemo(() => ({ viewPos, radius: lightFx ? 55 : 80, cell: 6 }), [viewPos, lightFx]);
  const close = useMemo(() => ({ viewPos, radius: lightFx ? 30 : 45, cell: 4 }), [viewPos, lightFx]);

  const ground = useMemo(() => groundGeometry(bounds, path, road, sea), [bounds, path, road, sea]);
  const roadGeo = useMemo(() => (road ? roadGeometry(bounds, road) : null), [bounds, road]);

  const mats = useMemo(() => ({
    ground: new THREE.MeshLambertMaterial({ vertexColors: true }),
    grass: swayMaterial(uTime.current, 0.22),
    tall: swayMaterial(uTime.current, 0.3),
    flower: new THREE.MeshLambertMaterial({ vertexColors: false }),
  }), []);

  // Grass, tall clumps, flowers: instanced, grown in a window around the viewer.
  const cells = (WINDOW * 2 + 1) ** 2;
  const perGrass = minimal ? 0 : lightFx ? 28 : 58;
  const perTall = minimal ? 0 : lightFx ? 2 : 4;
  const perFlower = minimal ? 0 : lightFx ? 2 : 4;
  const grassCount = perGrass * cells, tallCount = perTall * cells, flowerCount = perFlower * cells;
  const geos = useMemo(() => ({
    tuft: tuftGeometry(3, 0.3, '#56782f', '#b9c46a'),
    tall: tuftGeometry(6, 0.85, '#4f6e2c', '#c8bd6a'),
    flower: new THREE.IcosahedronGeometry(0.035, 0),
  }), []);
  const grassRef = useRef<THREE.InstancedMesh>(null);
  const tallRef = useRef<THREE.InstancedMesh>(null);
  const flowerRef = useRef<THREE.InstancedMesh>(null);
  // Covers bucketed by cell, so a tuft only checks the boxes near it.
  const coverByCell = useMemo(() => {
    const m = new Map<string, CoverBox[]>();
    for (const c of cover) {
      const x0 = Math.floor((c.x - c.w / 2 - 1) / CELL), x1 = Math.floor((c.x + c.w / 2 + 1) / CELL);
      const z0 = Math.floor((c.z - c.d / 2 - 1) / CELL), z1 = Math.floor((c.z + c.d / 2 + 1) / CELL);
      for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
        const k = `${i},${j}`; (m.get(k) ?? m.set(k, []).get(k)!).push(c);
      }
    }
    return m;
  }, [cover]);
  const shownCell = useRef<string | null>(null);
  const petals = useMemo(() => [new THREE.Color('#efeadf'), new THREE.Color('#e6c95a'), new THREE.Color('#b49ad0'), new THREE.Color('#d98a80')], []);

  const layoutGrass = (ccx: number, ccz: number) => {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s3 = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    let ng = 0, nt = 0, nf = 0;
    const put = (mesh: THREE.InstancedMesh | null, i: number, x: number, y: number, z: number, k: number, rot: number) => {
      if (!mesh) return;
      q.setFromAxisAngle(up, rot);
      mesh.setMatrixAt(i, m.compose(p.set(x, y, z), q, s3.set(k, k, k)));
    };
    for (let ci = ccx - WINDOW; ci <= ccx + WINDOW; ci++) for (let cj = ccz - WINDOW; cj <= ccz + WINDOW; cj++) {
      const x0 = ci * CELL, z0 = cj * CELL;
      // Nothing to grow beyond the foot of the hills.
      if (x0 + CELL < bounds.minX - 3 || x0 > bounds.maxX + 3 || z0 + CELL < bounds.minZ - 3 || z0 > bounds.maxZ + 3) continue;
      const near = coverByCell.get(`${ci},${cj}`) ?? [];
      const r = rng(((ci * 73856093) ^ (cj * 19349663)) | 0);
      const blocked = (x: number, z: number, margin: number) =>
        (sea === 'east' && x > bounds.maxX - 0.5) ||   // nothing grows off the quay
        (road && Math.abs(z - road.z) < road.width / 2 + 0.5 && x < (road.toX ?? Infinity)) ||
        clearings.some((c) => x > c.minX - margin && x < c.maxX + margin && z > c.minZ - margin && z < c.maxZ + margin) ||
        near.some((c) => Math.abs(x - c.x) < c.w / 2 + margin && Math.abs(z - c.z) < c.d / 2 + margin);
      const onPath = (x: number, z: number, d: number) => distToPath(x, z, path) < d;
      for (let k = 0; k < perGrass * 2 && ng < grassCount; k++) {
        const x = x0 + r() * CELL, z = z0 + r() * CELL, rot = r() * 6.283, sc = 0.7 + r() * 0.9, roll = r();
        if (blocked(x, z, 0.15)) continue;
        if (roll >= (onPath(x, z, 1.2) ? 0.08 : 0.35 + fbm(x * 0.12, z * 0.12) * 0.9)) continue;
        put(grassRef.current, ng++, x, 0, z, sc, rot);
      }
      for (let k = 0; k < perTall * 3 && nt < tallCount; k++) {
        const x = x0 + r() * CELL, z = z0 + r() * CELL, rot = r() * 6.283, sc = 0.85 + r() * 0.5;
        if (fbm(x * 0.07 + 9, z * 0.07) <= 0.56 || blocked(x, z, 0.4) || onPath(x, z, 2.5)) continue;
        put(tallRef.current, nt++, x, 0, z, sc, rot);
      }
      for (let k = 0; k < perFlower * 3 && nf < flowerCount; k++) {
        const x = x0 + r() * CELL, z = z0 + r() * CELL, sc = 0.8 + r() * 0.6, col = petals[Math.floor(r() * petals.length)];
        if (fbm(x * 0.1 + 3, z * 0.1) <= 0.5 || blocked(x, z, 0.3) || onPath(x, z, 1.6)) continue;
        put(flowerRef.current, nf, x, 0.22 + (nf % 5) * 0.03, z, sc, 0);
        flowerRef.current?.setColorAt(nf, col);
        nf++;
      }
    }
    for (const [mesh, n] of [[grassRef.current, ng], [tallRef.current, nt], [flowerRef.current, nf]] as const) {
      if (!mesh) continue;
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  };
  useFrame(() => {
    if (grassCount === 0) return;
    const v = viewPos();
    const cx = Math.floor(v.x / CELL), cz = Math.floor(v.z / CELL);
    const key = `${cx},${cz}`;
    if (shownCell.current === key) return;
    shownCell.current = key;
    layoutGrass(cx, cz);
  });
  useEffect(() => { shownCell.current = null; }, [coverByCell, grassCount, clearings]);

  useEffect(() => () => {
    Object.values(mats).forEach((m) => m.dispose());
    Object.values(geos).forEach((g) => g.dispose());
    ground.dispose(); roadGeo?.dispose();
  }, [mats, geos, ground, roadGeo]);

  return (
    <group>
      <mesh geometry={ground} material={mats.ground} receiveShadow />
      {roadGeo && <mesh geometry={roadGeo} material={mats.ground} receiveShadow />}
      <PropSet variants={kit.broadleaves} placements={props.broadleaves} cull={far} />
      <PropSet variants={kit.pines} placements={props.pines} cull={far} />
      <PropSet variants={kit.boulders} placements={props.boulders} cull={far} />
      <PropSet variants={kit.logs} placements={props.logs} cull={far} />
      <PropSet variants={kit.sedans} placements={props.sedans} cull={far} />
      <PropSet variants={kit.trucks} placements={props.trucks} cull={far} />
      <PropSet variants={kit.barriers} placements={props.barriers} cull={far} />
      <PropSet variants={kit.bushes} placements={props.bushes} cull={near} castShadow={!lightFx} />
      <PropSet variants={kit.pebbles} placements={props.pebbles} cull={close} castShadow={false} />
      {grassCount > 0 && <instancedMesh ref={grassRef} args={[geos.tuft, mats.grass, grassCount]} frustumCulled={false} />}
      {tallCount > 0 && <instancedMesh ref={tallRef} args={[geos.tall, mats.tall, tallCount]} frustumCulled={false} />}
      {flowerCount > 0 && <instancedMesh ref={flowerRef} args={[geos.flower, mats.flower, flowerCount]} frustumCulled={false} />}
    </group>
  );
}
