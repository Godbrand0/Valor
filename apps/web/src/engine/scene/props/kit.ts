/**
 * The prop kit: the shared toolbox every scenery prop is built with.
 *
 * A prop (a tree, a rock, a car…) is a `PropModel`: one or more geometry PARTS, each
 * drawn with one of a handful of shared materials. Models are built ONCE per session
 * (module-level caches in each prop file) in their own local space, and a map places
 * them with plain matrices. `PropSet` turns those placements into one InstancedMesh per
 * part, so a map of 50 trees or 5,000 costs the same draw calls. That is what makes a
 * prop reusable at any map size: the geometry never depends on where it stands.
 *
 * The look is stylised low-poly: flat-shaded faces, every face coloured by vertex
 * colour with baked lighting cues (dark crevices and undersides, sun-warmed tops, moss,
 * dirt at the ground line). No textures, so nothing to download.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type Geo = THREE.BufferGeometry;

/** Which shared material a part is drawn with (see `getPropMaterials`). */
export type PropMat = 'foliage' | 'stone' | 'paint' | 'trim' | 'glass';

export interface PropPart { geometry: Geo; mat: PropMat }
export interface PropModel { name: string; parts: PropPart[] }

// ── Randomness and noise (deterministic: every client builds the same props) ──
export function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 127.1 + y * 269.5 + z * 311.7) * 43758.5453;
  return h - Math.floor(h);
}
/** Smooth 3-D value noise in 0..1. */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v),
    l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v),
    w,
  );
}
/** Fractal noise, 0..1. */
export function fbm3(x: number, y: number, z: number, octaves = 3): number {
  let amp = 0.5, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) { sum += noise3(x * f, y * f, z * f) * amp; norm += amp; amp *= 0.5; f *= 2.03; }
  return sum / norm;
}
export const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// ── Geometry helpers ──
/** Non-indexed, no UVs: ready for per-face colour and for merging. */
export function prep(geo: Geo): Geo {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color' && k !== 'aSway') g.deleteAttribute(k);
  return g;
}

/** Move every vertex. Noise is a function of POSITION, so vertices that share a spot
 *  (the seams of a non-indexed mesh) move together and the surface never cracks. */
export function displace(geo: Geo, fn: (v: THREE.Vector3) => void): Geo {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    fn(v);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  return geo;
}

/** Colour each triangle (flat low-poly look) from its centroid and face normal. */
export function colorFaces(geo: Geo, fn: (out: THREE.Color, centroid: THREE.Vector3, normal: THREE.Vector3, face: number) => void): Geo {
  const g = prep(geo);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const cen = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const out = new THREE.Color();
  for (let i = 0; i + 2 < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    cen.copy(a).add(b).add(c).multiplyScalar(1 / 3);
    n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
    if (n.lengthSq() > 0) n.normalize(); else n.set(0, 1, 0);
    out.setRGB(1, 1, 1);
    fn(out, cen, n, i / 3);
    for (let j = 0; j < 3; j++) { col[(i + j) * 3] = out.r; col[(i + j) * 3 + 1] = out.g; col[(i + j) * 3 + 2] = out.b; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** One colour, with a little per-face jitter so big flat panels aren't dead. */
export function solid(geo: Geo, hex: string | THREE.Color, jitter = 0.04, seed = 1): Geo {
  const base = typeof hex === 'string' ? new THREE.Color(hex) : hex;
  const r = rng(seed);
  return colorFaces(geo, (out) => { out.copy(base).multiplyScalar(1 + (r() - 0.5) * jitter); });
}

/** How much each vertex moves in the wind (foliage only), from its position. */
export function setSway(geo: Geo, fn: (v: THREE.Vector3) => number): Geo {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const out = new Float32Array(pos.count);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) out[i] = fn(v.fromBufferAttribute(pos, i));
  geo.setAttribute('aSway', new THREE.BufferAttribute(out, 1));
  return geo;
}

/** Merge parts into one geometry: normalises attributes (position, normal, color,
 *  aSway) so any mix of builders merges cleanly. */
export function merge(parts: Geo[]): Geo {
  const ready = parts.map((p) => {
    const g = prep(p);
    const n = g.attributes.position.count;
    if (!g.attributes.color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    if (!g.attributes.aSway) g.setAttribute('aSway', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.computeVertexNormals();
    return g;
  });
  const out = mergeGeometries(ready);
  if (!out) throw new Error('prop merge failed');
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Place a +Y-aligned geometry so it runs from `from` along `dir` (unit). */
export function alignY(geo: Geo, from: THREE.Vector3, dir: THREE.Vector3): Geo {
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  geo.applyQuaternion(q);
  geo.translate(from.x, from.y, from.z);
  return geo;
}

/** A box with its own colour, placed by centre. */
export function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: string | THREE.Color, jitter = 0.03, seed = 1): Geo {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return solid(g, hex, jitter, seed);
}

// ── Shared materials ──
/** Wind clock for every swaying prop; FieldScenery ticks it. */
export const propWind = { value: 0 };

export interface PropMaterials { foliage: THREE.Material; stone: THREE.Material; paint: THREE.Material; trim: THREE.Material; glass: THREE.Material }
let MATS: PropMaterials | null = null;

/** Foliage: flat Lambert, both sides (open cones, thin crowns), with a wind sway in
 *  the vertex shader. Phase comes from where the instance stands, so a stand of trees
 *  ripples rather than nodding in step. */
function foliageMaterial(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWind = propWind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWind;\nattribute float aSway;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 propRoot = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #else
          vec3 propRoot = vec3(0.0);
        #endif
        float ph = uWind * 1.1 + propRoot.x * 0.21 + propRoot.z * 0.17;
        float gust = sin(ph) + 0.4 * sin(ph * 2.3 + 1.7);
        transformed.x += gust * aSway * 0.09;
        transformed.z += cos(ph * 0.8) * aSway * 0.05;
        transformed += objectNormal * sin(uWind * 5.0 + position.x * 2.3 + position.z * 2.9 + position.y) * aSway * 0.02;`);
  };
  m.customProgramCacheKey = () => 'valor-prop-foliage';
  return m;
}

export function getPropMaterials(): PropMaterials {
  if (MATS) return MATS;
  MATS = {
    foliage: foliageMaterial(),
    stone: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    // Car paint: a little gloss so the sun glints off a bonnet. Instance colour tints it.
    paint: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.35 }),
    trim: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.2 }),
    glass: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.08, metalness: 0.6 }),
  };
  return MATS;
}
