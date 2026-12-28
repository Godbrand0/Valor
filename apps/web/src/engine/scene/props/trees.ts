/**
 * Trees and bushes. Local space: the trunk's foot is at the origin, +Y up.
 *
 * A broadleaf is a bent, root-flared trunk, three or four branches, and a crown of
 * lumpy leaf clumps hung on the branch tips (not one blob on a stick). Every leaf face
 * is shaded by where it sits in the crown: dark inside and underneath, bright and
 * yellower where it faces the sky. A pine is a straight trunk under tiers of drooping,
 * ragged boughs. Both sway from the crown, never the trunk.
 *
 * The collision is just the trunk (a 0.5 m box in the mission data), so a crown is
 * kept above head height: nothing you can walk into hides inside the leaves.
 */
import * as THREE from 'three';
import { alignY, colorFaces, displace, fbm3, merge, noise3, rng, setSway, smooth, type Geo, type PropModel } from './kit';

const BARK = new THREE.Color('#5a4533'), BARK_DARK = new THREE.Color('#3b2c20'), MOSS = new THREE.Color('#566b2c');

/** Bark: vertical streaks, darker at the foot, moss creeping up one side. */
function barkColor(geo: Geo, seed: number, mossSide = 0.8): Geo {
  const r = rng(seed);
  return colorFaces(geo, (out, p, n) => {
    const ang = Math.atan2(p.z, p.x);
    const streak = noise3(ang * 2.2 + seed, p.y * 0.9, 0.5);
    out.copy(BARK_DARK).lerp(BARK, 0.35 + streak * 0.65);
    out.multiplyScalar(0.55 + smooth(0, 1.2, p.y) * 0.45 + (r() - 0.5) * 0.08); // dark foot
    const mossy = smooth(1.4, 0.1, p.y) * smooth(0.2, 0.9, n.x * Math.cos(mossSide) + n.z * Math.sin(mossSide));
    if (mossy > 0) out.lerp(MOSS, mossy * 0.7);
  });
}

/** A tapered limb from `from` along `dir`. */
function limb(from: THREE.Vector3, dir: THREE.Vector3, len: number, r0: number, r1: number, segs = 6): Geo {
  const g = new THREE.CylinderGeometry(r1, r0, len, segs, 2, true);
  g.translate(0, len / 2, 0);
  return alignY(g, from, dir);
}

/** One lumpy leaf clump: a noisy icosphere, flattened underneath. */
function clump(c: THREE.Vector3, radius: number, detail: number, seed: number): Geo {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  displace(g, (v) => {
    const k = 1 + (fbm3(v.x * 1.6 + seed, v.y * 1.6, v.z * 1.6) - 0.5) * 0.55;
    v.multiplyScalar(k);
    if (v.y < -radius * 0.25) v.y = -radius * 0.25 + (v.y + radius * 0.25) * 0.55; // flat-ish underside
    v.add(c);
  });
  return g;
}

interface LeafPalette { dark: string; mid: string; light: string; warm: string }
const LEAVES: LeafPalette[] = [
  { dark: '#24401a', mid: '#3f6b26', light: '#7aa23a', warm: '#a8b048' },
  { dark: '#2a4419', mid: '#4a7428', light: '#86aa3e', warm: '#c0a948' }, // late summer: a little gold
];

/** Shade leaf faces by their place in the crown. */
function leafColor(geo: Geo, centre: THREE.Vector3, size: THREE.Vector3, pal: LeafPalette, seed: number): Geo {
  const dark = new THREE.Color(pal.dark), mid = new THREE.Color(pal.mid), light = new THREE.Color(pal.light), warm = new THREE.Color(pal.warm);
  const r = rng(seed);
  const d = new THREE.Vector3();
  return colorFaces(geo, (out, p, n) => {
    d.subVectors(p, centre).divide(size);
    const outer = Math.min(1, d.length());            // 0 deep inside .. 1 the skin
    const up = n.y;
    out.copy(dark).lerp(mid, smooth(0.35, 0.95, outer));
    if (up > 0) out.lerp(light, up * up * 0.75 * smooth(0.5, 1, outer));
    if (up < -0.2) out.multiplyScalar(0.72);          // undersides in their own shade
    out.lerp(warm, smooth(0.62, 0.85, noise3(p.x * 0.6 + seed, p.y * 0.6, p.z * 0.6)) * 0.35 * Math.max(0, up));
    out.multiplyScalar(0.9 + r() * 0.2);              // leaf-to-leaf flicker
  });
}

export function broadleaf(seed: number, palette = 0): PropModel {
  const r = rng(seed);
  const trunkH = 2.9 + r() * 0.7;
  const bendA = r() * Math.PI * 2, bend = 0.12 + r() * 0.15;
  const lean = (y: number) => {
    const k = y / trunkH;
    return new THREE.Vector3(Math.cos(bendA) * bend * k * k + Math.sin(k * 3 + seed) * 0.05, 0, Math.sin(bendA) * bend * k * k);
  };
  // Trunk: tapered, root flare in lobes at the foot, bent toward the top.
  const trunk = new THREE.CylinderGeometry(0.17, 0.27, trunkH + 0.4, 10, 8, true);
  trunk.translate(0, (trunkH + 0.4) / 2 - 0.15, 0);
  displace(trunk, (v) => {
    const ang = Math.atan2(v.z, v.x);
    const flare = smooth(0.7, -0.1, v.y);
    const k = 1 + flare * (0.45 + 0.35 * Math.sin(ang * 5 + seed)) + (noise3(ang * 2, v.y * 1.5, seed) - 0.5) * 0.18;
    v.x *= k; v.z *= k;
    v.add(lean(v.y));
  });
  const wood: Geo[] = [barkColor(trunk, seed, r() * 6.28)];

  // Branches up and out of the top third; their tips carry the leaf clumps.
  const top = lean(trunkH).setY(trunkH);
  const tips: { p: THREE.Vector3; s: number }[] = [];
  const nb = 3 + Math.floor(r() * 2);
  for (let i = 0; i < nb; i++) {
    const a = (i / nb) * Math.PI * 2 + r() * 0.8;
    const h = trunkH * (0.68 + r() * 0.28);
    const tilt = 0.55 + r() * 0.45;
    const dir = new THREE.Vector3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
    const from = lean(h).setY(h);
    const len = 1.3 + r() * 0.9;
    wood.push(barkColor(limb(from, dir, len, 0.1, 0.045), seed + i + 1));
    tips.push({ p: from.clone().addScaledVector(dir, len * 0.95), s: 1.05 + r() * 0.45 });
  }

  // The crown: a big clump over the top, one on each branch tip, a few fillers.
  const crownC = top.clone().add(new THREE.Vector3(0, 1.2, 0));
  const leaves: Geo[] = [clump(crownC.clone().add(new THREE.Vector3(0, 0.35, 0)), 1.55 + r() * 0.3, 2, seed)];
  for (const t of tips) leaves.push(clump(t.p.clone().add(new THREE.Vector3(0, 0.35, 0)), t.s, 2, seed + leaves.length * 7));
  for (let i = 0; i < 3; i++) {
    const a = r() * Math.PI * 2, rr = 0.7 + r() * 0.8;
    leaves.push(clump(crownC.clone().add(new THREE.Vector3(Math.cos(a) * rr, -0.2 + r() * 0.9, Math.sin(a) * rr)), 0.85 + r() * 0.35, 1, seed + 40 + i));
  }
  const crownSize = new THREE.Vector3(2.4, 1.7, 2.4);
  const pal = LEAVES[palette % LEAVES.length];
  const leafGeo = leaves.map((g, i) => leafColor(g, crownC, crownSize, pal, seed + i * 3));
  const swayFrom = trunkH * 0.75;
  const all = [...wood, ...leafGeo].map((g) => setSway(g, (v) => smooth(swayFrom, swayFrom + 2.5, v.y)));
  return { name: `broadleaf-${seed}`, parts: [{ geometry: merge(all), mat: 'foliage' }] };
}

const PINE_DARK = new THREE.Color('#1c3320'), PINE_MID = new THREE.Color('#2f5232'), PINE_TIP = new THREE.Color('#5b7f3f');

export function pine(seed: number): PropModel {
  const r = rng(seed);
  const height = 8 + r() * 1.6;
  const trunk = new THREE.CylinderGeometry(0.07, 0.24, height * 0.9, 8, 6, true);
  trunk.translate(0, height * 0.45 - 0.1, 0);
  displace(trunk, (v) => {
    const ang = Math.atan2(v.z, v.x);
    const k = 1 + smooth(0.5, -0.1, v.y) * (0.35 + 0.3 * Math.sin(ang * 4 + seed));
    v.x *= k; v.z *= k;
  });
  const parts: Geo[] = [barkColor(trunk, seed, r() * 6.28)];

  // Tiers of boughs from ~1.7 m up. Each tier is a dark inner cone (so you never see
  // sky through the middle) ringed by separate drooping boughs: a ragged, feathery
  // silhouette from any distance, not a stack of lampshades.
  const tiers = 6 + Math.floor(r() * 2);
  const base = 1.7 + r() * 0.3;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y0 = base + (height - base - 1.4) * t;
    const rad = 2.3 * (1 - t * 0.82) + 0.25;
    const h = 1.4 + (1 - t) * 0.6;
    const core = new THREE.ConeGeometry(rad * 0.55, h, 9, 1, true);
    core.translate(0, y0 + h / 2 + 0.1, 0);
    parts.push(colorFaces(core, (out) => { out.copy(PINE_DARK).multiplyScalar(0.8 + r() * 0.15); }));
    const n = 7 + Math.floor((1 - t) * 4);
    const twist = r() * Math.PI * 2;
    for (let k = 0; k < n; k++) {
      const a = twist + (k / n) * Math.PI * 2 + (r() - 0.5) * 0.3;
      const reach = rad * (0.85 + r() * 0.3);
      const half = (Math.PI / n) * (1.05 + r() * 0.3);
      const sag = 0.35 + r() * 0.4 + (1 - t) * 0.25;
      const at = (ang: number, rr: number, y: number) => new THREE.Vector3(Math.cos(ang) * rr, y, Math.sin(ang) * rr);
      const root = at(a, 0.05, y0 + h * 0.92);
      const ridge = at(a, reach * 0.55, y0 + h * 0.5 + 0.08);     // the bough's raised spine
      const tip = at(a, reach, y0 - sag);
      const l = at(a - half, reach * 0.62, y0 + h * 0.3 - sag * 0.3);
      const rt = at(a + half, reach * 0.62, y0 + h * 0.3 - sag * 0.3);
      const lt = at(a - half * 0.45, reach * 0.9, y0 - sag * 0.75);   // ragged sub-tips
      const rtt = at(a + half * 0.45, reach * 0.9, y0 - sag * 0.75);
      const tri = [root, l, ridge, root, ridge, rt, l, lt, ridge, ridge, rtt, rt, lt, tip, ridge, ridge, tip, rtt];
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(tri.flatMap((v) => v.toArray()), 3));
      parts.push(colorFaces(g, (out, p, nrm) => {
        const outer = Math.hypot(p.x, p.z) / reach;
        out.copy(PINE_DARK).lerp(PINE_MID, smooth(0.15, 0.6, outer));
        if (outer > 0.6) out.lerp(PINE_TIP, (outer - 0.6) * 1.3 * Math.max(0.3, Math.abs(nrm.y)));
        if (nrm.y < 0) out.multiplyScalar(0.75);
        out.multiplyScalar(0.86 + t * 0.18 + (r() - 0.5) * 0.12);
      }));
    }
  }
  // A spire on top.
  const spire = new THREE.ConeGeometry(0.32, 1.5, 7, 1, false);
  spire.translate(0, height - 0.6, 0);
  parts.push(colorFaces(spire, (out, _p, nrm) => { out.copy(PINE_MID).lerp(PINE_TIP, Math.max(0, nrm.y) * 0.4); }));
  const all = parts.map((g) => setSway(g, (v) => smooth(2, height, v.y) * 0.8));
  return { name: `pine-${seed}`, parts: [{ geometry: merge(all), mat: 'foliage' }] };
}

/** A low shrub (scenery only: it doesn't stop bullets). About 1.6 m across, 0.8 tall. */
export function bush(seed: number): PropModel {
  const r = rng(seed);
  const parts: Geo[] = [];
  const n = 4 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2, rr = i === 0 ? 0 : 0.3 + r() * 0.35;
    const s = i === 0 ? 0.5 : 0.28 + r() * 0.2;
    parts.push(clump(new THREE.Vector3(Math.cos(a) * rr, s * 0.6, Math.sin(a) * rr), s, 1, seed + i * 11));
  }
  const pal = LEAVES[seed % LEAVES.length];
  const centre = new THREE.Vector3(0, 0.25, 0), size = new THREE.Vector3(0.8, 0.5, 0.8);
  const all = parts.map((g, i) => setSway(leafColor(g, centre, size, pal, seed + i), (v) => smooth(0.1, 0.8, v.y) * 0.5));
  return { name: `bush-${seed}`, parts: [{ geometry: merge(all), mat: 'foliage' }] };
}

let TREES: PropModel[] | null = null, PINES: PropModel[] | null = null, BUSHES: PropModel[] | null = null;
/** The broadleaf variants (built once). */
export function getBroadleaves(): PropModel[] { return (TREES ??= [broadleaf(11, 0), broadleaf(29, 1), broadleaf(47, 0)]); }
export function getPines(): PropModel[] { return (PINES ??= [pine(5), pine(23)]); }
export function getBushes(): PropModel[] { return (BUSHES ??= [bush(3), bush(8)]); }
