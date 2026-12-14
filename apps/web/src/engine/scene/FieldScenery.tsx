'use client';
/**
 * Open-country scenery for a `terrain: 'field'` op (campaign op 16 onward).
 *
 * Everything the player SEES in the open field: painted grass ground with the dirt
 * path and the road, swaying grass, tall clumps and wildflowers, and the solid
 * scenery the mission's cover boxes stand for — rocks, trees, fallen logs, cars, a
 * truck and a concrete barrier — plus a wooden fence on the map's edge.
 *
 * Collision is NOT here: the cover boxes in the mission data are the colliders
 * (bullets, bodies, the climb), and these meshes are built to sit on them. The
 * hills and trees past the fence are Outskirts.
 *
 * Draw calls are the budget: every kind of thing is one merged or instanced mesh,
 * so the whole field is ~16 draws however much grass there is.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CoverBox } from '../fps';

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

/** Distance from (x,z) to a polyline. */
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

function groundGeometry(b: Bounds, path: readonly [number, number][], road?: { z: number; width: number }) {
  const pad = 4; // a little under the foot of the hills (Outskirts) on every side
  const w = b.maxX - b.minX + pad * 2, d = b.maxZ - b.minZ + pad * 2;
  const g = new THREE.PlaneGeometry(w, d, Math.round(w / 0.9), Math.round(d / 0.9));
  g.rotateX(-Math.PI / 2);
  g.translate((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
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
    if (road) {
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

function roadGeometry(b: Bounds, road: { z: number; width: number }) {
  const x0 = b.minX - 4, x1 = b.maxX + 4, len = x1 - x0;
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

// ── Solid scenery (built to sit on the mission's cover boxes) ─────────────────
function rockGeometry(c: CoverBox, seed: number): THREE.BufferGeometry {
  const r = rng(seed);
  const g = new THREE.IcosahedronGeometry(1, 1);
  const pos = g.attributes.position as THREE.BufferAttribute;
  // Lumpy, flat-bottomed: jitter every vertex, squash the underside into the ground.
  for (let i = 0; i < pos.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(pos, i);
    const k = 0.82 + r() * 0.32;
    v.multiplyScalar(k);
    if (v.y < -0.35) v.y = -0.35 - (v.y + 0.35) * 0.2;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  const ni = g.toNonIndexed();
  ni.deleteAttribute('uv');
  // A touch bigger than its collision box, so the box's square corners sit inside the
  // stone: a round shot at the edge of a rock should hit stone, not air.
  ni.scale(c.w * 0.7, c.h * 0.8, c.d * 0.72);
  ni.rotateY((r() - 0.5) * 0.5);
  ni.translate(c.x, c.h * 0.3, c.z);
  // Grey stone, warmer in the cracks, moss where the face looks up.
  const p2 = ni.attributes.position as THREE.BufferAttribute;
  ni.computeVertexNormals();
  const nrm = ni.attributes.normal as THREE.BufferAttribute;
  const col = new Float32Array(p2.count * 3);
  const stone = new THREE.Color('#8c8a83'), warm = new THREE.Color('#7a6e60'), moss = new THREE.Color('#5d6e34'), cc = new THREE.Color();
  for (let i = 0; i < p2.count; i += 3) {
    const ny = (nrm.getY(i) + nrm.getY(i + 1) + nrm.getY(i + 2)) / 3;
    cc.copy(stone).lerp(warm, r() * 0.6).multiplyScalar(0.85 + r() * 0.25);
    if (ny > 0.55 && r() < 0.55) cc.lerp(moss, 0.55);
    for (let j = 0; j < 3; j++) { col[(i + j) * 3] = cc.r; col[(i + j) * 3 + 1] = cc.g; col[(i + j) * 3 + 2] = cc.b; }
  }
  ni.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return ni;
}

function treeGeometry(c: CoverBox, seed: number): THREE.BufferGeometry {
  const r = rng(seed);
  const trunkH = 3.4 + r() * 0.8;
  const trunk = new THREE.CylinderGeometry(0.22, 0.36, trunkH, 7);
  trunk.translate(c.x, trunkH / 2, c.z);
  const parts = [paint(trunk, '#4d3826', 0.15, seed)];
  // A crown of a few overlapping blobs: reads as a leafy tree, not a lollipop.
  const greens = ['#4a7a2c', '#5a8a32', '#3f6b28', '#6a9638'];
  for (let i = 0; i < 4; i++) {
    const blob = new THREE.IcosahedronGeometry(1.3 + r() * 0.8, 1);
    const a = r() * Math.PI * 2, rr = i === 0 ? 0 : 0.9 + r() * 0.6;
    blob.scale(1, 0.85, 1);
    blob.translate(c.x + Math.cos(a) * rr, trunkH + 0.6 + r() * 1.3, c.z + Math.sin(a) * rr);
    parts.push(paint(blob, greens[(i + seed) % greens.length], 0.25, seed + i));
  }
  return mergeGeometries(parts);
}

function logGeometry(c: CoverBox, seed: number): THREE.BufferGeometry {
  const alongX = c.w >= c.d;
  const len = alongX ? c.w : c.d, rad = c.h / 2;
  const body = new THREE.CylinderGeometry(rad, rad * 1.08, len, 9);
  const ring = new THREE.CylinderGeometry(rad * 0.85, rad * 0.85, len + 0.02, 9, 1, false);
  body.rotateZ(Math.PI / 2); ring.rotateZ(Math.PI / 2);
  if (!alongX) { body.rotateY(Math.PI / 2); ring.rotateY(Math.PI / 2); }
  body.translate(c.x, rad, c.z); ring.translate(c.x, rad, c.z);
  return mergeGeometries([paint(body, '#5a4330', 0.2, seed), paint(ring, '#b9935e', 0.1, seed + 1)]);
}

const CAR_PAINT = ['#8a3a32', '#4f6f86', '#c9b98f', '#5f6b44', '#7a7f86', '#a8573a'];

/** A low-poly saloon: body, glass cabin, roof, wheels, lights. Length along X. */
function carGeometry(c: CoverBox, seed: number): THREE.BufferGeometry {
  const r = rng(seed);
  const L = c.w, W = c.d;
  const paintHex = CAR_PAINT[seed % CAR_PAINT.length];
  const dir = r() < 0.5 ? 1 : -1; // which end is the front
  const parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: string, j = 0.06) => {
    const b = new THREE.BoxGeometry(w, h, d); b.translate(c.x + x, y, c.z + z); parts.push(paint(b, hex, j, seed + parts.length));
  };
  box(L, 0.62, W * 0.96, 0, 0.62, 0, paintHex);                         // body
  box(L * 0.97, 0.12, W * 0.98, 0, 0.34, 0, '#2a2b2d');                 // sill / bumpers
  // Centred: the cabin's collision box (campaign `car`) sits exactly here.
  box(L * 0.5, 0.5, W * 0.84, 0, 1.18, 0, '#26323b', 0.02);             // glass cabin
  box(L * 0.46, 0.07, W * 0.8, 0, 1.44, 0, paintHex);                   // roof
  box(0.06, 0.12, 0.34, dir * L * 0.5, 0.72, W * 0.3, '#f2e7c4', 0);    // headlights
  box(0.06, 0.12, 0.34, dir * L * 0.5, 0.72, -W * 0.3, '#f2e7c4', 0);
  box(0.06, 0.1, 0.3, -dir * L * 0.5, 0.74, W * 0.32, '#8e2a22', 0);    // tail lights
  box(0.06, 0.1, 0.3, -dir * L * 0.5, 0.74, -W * 0.32, '#8e2a22', 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const wh = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 12);
    wh.rotateX(Math.PI / 2); wh.translate(c.x + sx * L * 0.32, 0.34, c.z + sz * (W * 0.48));
    parts.push(paint(wh, '#1b1b1d'));
  }
  // Abandoned: one door hangs a little open on some of them.
  if (r() < 0.5) box(0.9, 0.55, 0.06, dir * L * 0.08, 0.86, (W / 2 + 0.25) * (r() < 0.5 ? 1 : -1), paintHex);
  return mergeGeometries(parts);
}

/** A box truck: cab + cargo box. Length along X. */
function truckGeometry(c: CoverBox, seed: number): THREE.BufferGeometry {
  const L = c.w, W = c.d, parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: string, j = 0.05) => {
    const b = new THREE.BoxGeometry(w, h, d); b.translate(c.x + x, y, c.z + z); parts.push(paint(b, hex, j, seed + parts.length));
  };
  box(L * 0.68, 2.1, W, -L * 0.16, 1.55, 0, '#b9b5aa');       // cargo box
  box(L * 0.68 + 0.02, 0.1, W + 0.02, -L * 0.16, 1.6, 0, '#8e2a22', 0); // a stripe
  box(L * 0.28, 1.25, W * 0.94, L * 0.35, 1.05, 0, '#4f6f86'); // cab
  box(L * 0.2, 0.55, W * 0.86, L * 0.37, 1.55, 0, '#26323b', 0.02); // windscreen block
  box(L, 0.3, W * 0.9, 0, 0.45, 0, '#2a2b2d');                  // chassis
  for (const sx of [-0.38, 0.05, 0.36]) for (const sz of [-1, 1]) {
    const wh = new THREE.CylinderGeometry(0.45, 0.45, 0.3, 12);
    wh.rotateX(Math.PI / 2); wh.translate(c.x + sx * L, 0.45, c.z + sz * (W * 0.46));
    parts.push(paint(wh, '#1b1b1d'));
  }
  return mergeGeometries(parts);
}

/** A concrete jersey barrier with red/white bands. */
function barrierGeometry(c: CoverBox, seed: number): THREE.BufferGeometry {
  const alongX = c.w >= c.d, L = alongX ? c.w : c.d, T = alongX ? c.d : c.w;
  const shape = new THREE.Shape();
  shape.moveTo(-T / 2, 0); shape.lineTo(T / 2, 0); shape.lineTo(T * 0.22, c.h * 0.35);
  shape.lineTo(T * 0.15, c.h); shape.lineTo(-T * 0.15, c.h); shape.lineTo(-T * 0.22, c.h * 0.35); shape.lineTo(-T / 2, 0);
  const body = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false });
  body.translate(0, 0, -L / 2);
  if (alongX) body.rotateY(Math.PI / 2);
  body.translate(c.x, 0, c.z);
  const parts = [paint(body, '#b8b4aa', 0.08, seed)];
  for (let i = 0; i < 4; i++) {
    const band = new THREE.BoxGeometry(alongX ? L * 0.12 : T * 0.34, 0.14, alongX ? T * 0.34 : L * 0.12);
    const o = (i - 1.5) * L * 0.25;
    band.translate(c.x + (alongX ? o : 0), c.h * 0.72, c.z + (alongX ? 0 : o));
    parts.push(paint(band, i % 2 ? '#d9d6cc' : '#b8322a', 0));
  }
  return mergeGeometries(parts);
}

/** Where the road meets the hills, a barrier across it on each side. */
function roadEndsGeometry(b: Bounds, road?: { z: number; width: number }): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  if (road) for (const x of [b.minX - 0.4, b.maxX + 0.4]) {
    parts.push(barrierGeometry({ x, z: road.z, w: 0.6, d: road.width * 0.8, h: 0.9 }, 7));
  }
  return mergeGeometries(parts);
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

export function FieldScenery({ cover, bounds, path, road, minimal, lightFx, viewPos }: {
  /** Where the viewer is (the grass window follows it). */
  viewPos: () => { x: number; z: number };
  cover: readonly CoverBox[];
  bounds: Bounds;
  path: readonly [number, number][];
  road?: { z: number; width: number };
  /** Lowest tier: no grass or flowers. */
  minimal: boolean;
  /** Phones / light tier: a lighter lawn. */
  lightFx: boolean;
}) {
  const uTime = useRef({ value: 0 });
  useFrame((_, dt) => { uTime.current.value += dt; });

  const solid = useMemo(() => {
    const by = (k: CoverBox['kind']) => cover.filter((c) => c.kind === k);
    const merge = (list: THREE.BufferGeometry[]) => (list.length ? mergeGeometries(list) : null);
    return {
      rocks: merge(by('rock').map((c, i) => rockGeometry(c, 101 + i * 13))),
      trees: merge(by('tree').map((c, i) => treeGeometry(c, 7 + i * 5))),
      logs: merge(by('log').map((c, i) => logGeometry(c, 3 + i))),
      cars: merge([
        ...by('car').map((c, i) => carGeometry(c, i * 7 + 2)),
        ...by('truck').map((c, i) => truckGeometry(c, 50 + i)),
        ...by('barrier').map((c, i) => barrierGeometry(c, 80 + i)),
      ]),
      // No perimeter fence: the map's edge is the foot of the hills. The road is
      // closed off with a barrier where it meets them.
      fence: roadEndsGeometry(bounds, road),
    };
  }, [cover, bounds, road]);

  const ground = useMemo(() => groundGeometry(bounds, path, road), [bounds, path, road]);
  const roadGeo = useMemo(() => (road ? roadGeometry(bounds, road) : null), [bounds, road]);

  const mats = useMemo(() => ({
    ground: new THREE.MeshLambertMaterial({ vertexColors: true }),
    flat: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    smooth: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.15 }),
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
        (road && Math.abs(z - road.z) < road.width / 2 + 0.5) ||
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
  useEffect(() => { shownCell.current = null; }, [coverByCell, grassCount]);

  useEffect(() => () => {
    Object.values(mats).forEach((m) => m.dispose());
    Object.values(geos).forEach((g) => g.dispose());
    ground.dispose(); roadGeo?.dispose();
    Object.values(solid).forEach((g) => g?.dispose());
  }, [mats, geos, ground, roadGeo, solid]);

  return (
    <group>
      <mesh geometry={ground} material={mats.ground} receiveShadow />
      {roadGeo && <mesh geometry={roadGeo} material={mats.ground} receiveShadow />}
      {solid.rocks && <mesh geometry={solid.rocks} material={mats.flat} castShadow receiveShadow />}
      {solid.trees && <mesh geometry={solid.trees} material={mats.flat} castShadow receiveShadow />}
      {solid.logs && <mesh geometry={solid.logs} material={mats.flat} castShadow receiveShadow />}
      {solid.cars && <mesh geometry={solid.cars} material={mats.smooth} castShadow receiveShadow />}
      <mesh geometry={solid.fence} material={mats.flat} castShadow receiveShadow />
      {grassCount > 0 && <instancedMesh ref={grassRef} args={[geos.tuft, mats.grass, grassCount]} frustumCulled={false} />}
      {tallCount > 0 && <instancedMesh ref={tallRef} args={[geos.tall, mats.tall, tallCount]} frustumCulled={false} />}
      {flowerCount > 0 && <instancedMesh ref={flowerRef} args={[geos.flower, mats.flower, flowerCount]} frustumCulled={false} />}
    </group>
  );
}
