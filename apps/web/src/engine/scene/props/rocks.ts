/**
 * Rocks. Local space: a UNIT boulder that fills x,z ∈ [-0.5, 0.5] and y ∈ [0, 1]
 * (its foot sunk a little below 0), so a placement scales it straight onto a cover
 * box's footprint and height.
 *
 * Shape: a dense icosphere pushed out by fractal noise, then cut by a few random planes
 * so it has the flat fractured faces real stone breaks into, and flattened where it
 * sits. Colour: grey stone with warm and cool streaks, layered bands, dark in the
 * hollows and at the ground line, lichen and moss on the faces that look up.
 */
import * as THREE from 'three';
import { colorFaces, displace, fbm3, merge, noise3, rng, smooth, type PropModel } from './kit';

interface StoneTone { base: string; warm: string; cool: string }
const TONES: StoneTone[] = [
  { base: '#74716a', warm: '#75634f', cool: '#5c636e' }, // granite grey
  { base: '#837b6b', warm: '#8a6f52', cool: '#686760' }, // sandstone-ish
  { base: '#5f5f63', warm: '#655a51', cool: '#4c535c' }, // dark basalt
];
const MOSS = new THREE.Color('#5c6f30'), LICHEN = new THREE.Color('#b3ad7c'), DIRT = new THREE.Color('#5a4a38');

export function boulder(seed: number, detail = 2, tone = seed % TONES.length): PropModel {
  const r = rng(seed);
  const g = new THREE.IcosahedronGeometry(1, detail);
  // Fracture planes: anything past a plane is sheared back onto it.
  const cuts = Array.from({ length: 4 + Math.floor(r() * 3) }, () => {
    const n = new THREE.Vector3(r() - 0.5, (r() - 0.3) * 0.9, r() - 0.5).normalize();
    return { n, d: 0.62 + r() * 0.2 };
  });
  const stretch = new THREE.Vector3(1 + r() * 0.25, 0.8 + r() * 0.3, 1 + r() * 0.25);
  displace(g, (v) => {
    const k = 1 + (fbm3(v.x * 1.3 + seed, v.y * 1.3, v.z * 1.3, 4) - 0.5) * 0.6;
    v.multiplyScalar(k).multiply(stretch);
    for (const c of cuts) {
      const over = v.dot(c.n) - c.d;
      if (over > 0) v.addScaledVector(c.n, -over * 0.92);
    }
    if (v.y < -0.3) v.y = -0.3 + (v.y + 0.3) * 0.15; // sits flat
  });
  // Normalise into the unit box, foot slightly buried.
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  const size = new THREE.Vector3(), mid = new THREE.Vector3();
  bb.getSize(size); bb.getCenter(mid);
  g.translate(-mid.x, -bb.min.y, -mid.z);
  g.scale(1 / size.x, 1.06 / size.y, 1 / size.z);
  g.translate(0, -0.06, 0);

  const t = TONES[tone];
  const base = new THREE.Color(t.base), warm = new THREE.Color(t.warm), cool = new THREE.Color(t.cool);
  const geo = colorFaces(g, (out, p, n) => {
    // Hollows: how far this face sits inside the rock's rough envelope.
    const env = Math.hypot(p.x * 2, (p.y - 0.45) * 2, p.z * 2);
    const hollow = smooth(0.95, 0.6, env);
    out.copy(base).lerp(warm, smooth(0.45, 0.75, noise3(p.x * 3 + seed, p.y * 3, p.z * 3)) * 0.7);
    out.lerp(cool, smooth(0.5, 0.8, noise3(p.x * 2, p.y * 5 + seed, p.z * 2)) * 0.5);
    out.multiplyScalar(0.88 + Math.sin(p.y * 22 + noise3(p.x * 4, 0, p.z * 4) * 3) * 0.08); // strata
    out.multiplyScalar(1 - hollow * 0.42);
    out.multiplyScalar(0.86 + n.y * 0.12);
    // Moss and lichen on the faces that look up, in noisy patches.
    if (n.y > 0.35) {
      const m = smooth(0.45, 0.7, fbm3(p.x * 2.5 + seed, p.y * 2.5, p.z * 2.5)) * smooth(0.35, 0.8, n.y);
      out.lerp(MOSS, m * 0.75);
      if (noise3(p.x * 9, p.y * 9 + seed, p.z * 9) > 0.78) out.lerp(LICHEN, 0.5);
    }
    // Earth splashed up the foot.
    out.lerp(DIRT, smooth(0.2, 0, p.y) * 0.6);
    out.multiplyScalar(0.94 + r() * 0.12);
  });
  return { name: `boulder-${seed}`, parts: [{ geometry: merge([geo]), mat: 'stone' }] };
}

let ROCKS: PropModel[] | null = null, PEBBLES: PropModel[] | null = null;
/** The boulder variants (built once). */
export function getBoulders(): PropModel[] { return (ROCKS ??= [boulder(101), boulder(214), boulder(337), boulder(452), boulder(566)]); }
/** Small stones for ground clutter: lower detail, same look. */
export function getPebbles(): PropModel[] { return (PEBBLES ??= [boulder(71, 1, 0), boulder(83, 1, 1)]); }
