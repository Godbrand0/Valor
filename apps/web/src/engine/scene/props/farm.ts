/**
 * Farm props: silo, tractor, square and round bales, water trough, wind pump,
 * scarecrow, fence post and rail, and the crops (wheat clumps, cabbages). Each is a
 * PropModel (scene/props/kit) built once in local space, standing on y = 0 and
 * facing +x where it has a front, drawn through PropSet.
 */
import * as THREE from 'three';
import { box, colorFaces, merge, noise3, rng, setSway, solid, type Geo, type PropModel } from './kit';

function cyl(rTop: number, rBot: number, h: number, x: number, y: number, z: number, hex: string, seg = 12, jitter = 0.03): Geo {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg);
  g.translate(x, y, z);
  return solid(g, hex, jitter);
}
/** A wheel with its axle along z, standing on the ground at (x, z). */
function wheelZ(r: number, w: number, x: number, z: number, hex: string, seg: number): Geo {
  const g = new THREE.CylinderGeometry(r, r, w, seg);
  g.rotateX(Math.PI / 2);
  g.translate(x, r, z);
  return solid(g, hex, 0.04);
}

/** A grain silo: corrugated steel bands, a conical cap, a ladder up the side. */
export function silo(): PropModel {
  const R = 2.4, H = 9.4;
  const shell = new THREE.CylinderGeometry(R, R, H, 20, 12, true);
  shell.translate(0, H / 2 + 0.4, 0);
  const body = colorFaces(shell, (out, p) => {
    const band = Math.floor(p.y / 0.78) % 2;
    out.set(band ? '#b9bec2' : '#a6abb0').multiplyScalar(0.92 + noise3(p.x * 0.6, p.y * 0.2, p.z * 0.6) * 0.14);
    if (p.y < 1.6) out.lerp(new THREE.Color('#7d6a52'), (1.6 - p.y) * 0.25); // splashed with mud
  });
  const cap = new THREE.ConeGeometry(R + 0.15, 1.7, 20, 1, true);
  cap.translate(0, H + 0.4 + 0.85, 0);
  const g = merge([
    cyl(R + 0.12, R + 0.18, 0.4, 0, 0.2, 0, '#8d8a82', 20),           // the concrete pad
    body,
    solid(cap, '#9aa0a5', 0.05),
    cyl(0.35, 0.35, 0.5, 0, H + 2.35, 0, '#8f959a', 8),                 // the vent
    // ladder: two rails and rungs on the +x side, a cage round its top half
    box(0.06, H, 0.06, R + 0.25, H / 2 + 0.4, -0.25, '#5d6266', 0), box(0.06, H, 0.06, R + 0.25, H / 2 + 0.4, 0.25, '#5d6266', 0),
    ...Array.from({ length: 22 }, (_, i) => box(0.05, 0.05, 0.5, R + 0.25, 0.9 + i * 0.42, 0, '#5d6266', 0)),
    // the auger chute down the side
    (() => { const c = new THREE.CylinderGeometry(0.22, 0.22, 6.5, 8); c.rotateZ(0.5); c.translate(-R - 1.2, 5.2, 0); return solid(c, '#9a7b35'); })(),
  ]);
  return { name: 'silo', parts: [{ geometry: g, mat: 'stone' }] };
}

/** A farm tractor, nose to +x: big rear wheels, a bonnet, a glazed cab. Paint tints. */
export function tractor(): PropModel {
  const paint = merge([
    box(1.9, 0.7, 1.0, 0.85, 1.05, 0, '#ffffff', 0.02),         // bonnet
    box(0.25, 0.75, 1.05, 1.82, 1.0, 0, '#ffffff', 0.02),        // grille surround
    box(1.5, 0.5, 1.5, -0.55, 0.95, 0, '#ffffff', 0.02),         // the body under the cab
    ...[-1, 1].map((s) => box(1.1, 0.08, 0.5, -0.9, 1.75, s * 0.85, '#ffffff', 0.02)), // mudguards
    box(1.45, 0.1, 1.55, -0.55, 2.75, 0, '#ffffff', 0.02),       // cab roof
  ]);
  const trim = merge([
    ...[-1, 1].map((s) => wheelZ(0.82, 0.5, -0.95, s * 0.85, '#232323', 16)),   // rear
    ...[-1, 1].map((s) => wheelZ(0.46, 0.32, 1.35, s * 0.68, '#262626', 14)),   // front
    ...[-1, 1].map((s) => wheelZ(0.42, 0.52, -0.95, s * 0.85, '#c9b13a', 12)),  // hubs
    ...[-1, 1].map((s) => wheelZ(0.22, 0.34, 1.35, s * 0.68, '#c9b13a', 10)),
    box(0.1, 0.6, 0.1, -1.25, 2.4, 0.62, '#2b2b2b', 0), box(0.1, 0.6, 0.1, 0.12, 2.4, 0.62, '#2b2b2b', 0),
    box(0.1, 0.6, 0.1, -1.25, 2.4, -0.62, '#2b2b2b', 0), box(0.1, 0.6, 0.1, 0.12, 2.4, -0.62, '#2b2b2b', 0),
    cyl(0.06, 0.06, 1.2, 1.2, 2.0, 0.35, '#3a3a3a', 6),          // exhaust
    box(0.06, 0.4, 0.9, 1.95, 1.0, 0, '#3a3a3a', 0),              // grille
  ]);
  const glass = merge([box(1.3, 0.62, 1.32, -0.55, 2.38, 0, '#9ec3cf', 0)]);
  return { name: 'tractor', parts: [{ geometry: paint, mat: 'paint' }, { geometry: trim, mat: 'trim' }, { geometry: glass, mat: 'glass' }] };
}

/** One large square bale (2.4 × 0.9 × 1.2, long along x), with its twine. */
export function squareBale(): PropModel {
  const r = rng(31);
  const b = new THREE.BoxGeometry(2.38, 0.88, 1.18, 6, 2, 3);
  b.translate(0, 0.44, 0);
  const g = merge([
    colorFaces(b, (out, p) => { out.set('#c9ad62').multiplyScalar(0.85 + r() * 0.22 + noise3(p.x * 3, p.y * 3, p.z * 3) * 0.08); }),
    ...[-0.7, 0, 0.7].map((x) => box(0.03, 0.9, 1.2, x, 0.44, 0, '#d9d3c2', 0)),
  ]);
  return { name: 'squarebale', parts: [{ geometry: g, mat: 'stone' }] };
}

/** A round bale (r 0.75, 1.25 long), lying with its axis along x, wrapped faces darker. */
export function roundBale(): PropModel {
  const r = rng(37);
  const c = new THREE.CylinderGeometry(0.75, 0.75, 1.25, 16, 2);
  c.rotateZ(Math.PI / 2);
  c.translate(0, 0.75, 0);
  const g = colorFaces(c, (out, p, n) => {
    const end = Math.abs(n.x) > 0.9;
    out.set(end ? '#b39550' : '#c6aa5f').multiplyScalar(0.86 + r() * 0.2);
    if (end) out.multiplyScalar(0.9 + Math.sin(Math.hypot(p.y - 0.75, p.z) * 18) * 0.08); // the spiral
  });
  return { name: 'roundbale', parts: [{ geometry: merge([g]), mat: 'stone' }] };
}

/** A galvanised water trough (2.4 × 0.7, 0.7 high), water inside. */
export function trough(): PropModel {
  const g = merge([
    box(2.4, 0.06, 0.7, 0, 0.12, 0, '#8e979c', 0.02),
    box(2.4, 0.6, 0.05, 0, 0.42, 0.33, '#9aa3a8', 0.03), box(2.4, 0.6, 0.05, 0, 0.42, -0.33, '#9aa3a8', 0.03),
    box(0.05, 0.6, 0.7, 1.18, 0.42, 0, '#9aa3a8', 0.03), box(0.05, 0.6, 0.7, -1.18, 0.42, 0, '#9aa3a8', 0.03),
    ...[-0.9, 0.9].map((x) => box(0.12, 0.12, 0.8, x, 0.06, 0, '#5c5f60', 0)),
  ]);
  const water = merge([box(2.3, 0.02, 0.62, 0, 0.6, 0, '#3e6670', 0)]);
  return { name: 'trough', parts: [{ geometry: g, mat: 'trim' }, { geometry: water, mat: 'glass' }] };
}

/** A wind pump: a tapering four-legged steel tower, the bladed wheel and tail vane on top. */
export function windPump(): PropModel {
  const H = 8.2, legs: Geo[] = [];
  const STEEL = '#7d848a';
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const from = new THREE.Vector3(sx * 0.9, 0, sz * 0.9), to = new THREE.Vector3(sx * 0.18, H, sz * 0.18);
    const len = from.distanceTo(to);
    const g = new THREE.BoxGeometry(0.08, len, 0.08);
    g.translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize()));
    g.translate(from.x, 0, from.z);
    legs.push(solid(g, STEEL, 0.02));
  }
  // Cross girts every 2 m.
  for (let y = 1.5; y < H; y += 2) {
    const k = 0.9 - (0.72 * y) / H;
    for (const s of [-1, 1]) { legs.push(box(k * 2, 0.05, 0.05, 0, y, s * k, STEEL, 0)); legs.push(box(0.05, 0.05, k * 2, s * k, y, 0, STEEL, 0)); }
  }
  // The wheel faces +x: blades fanned round a hub, a ring, and the tail behind.
  const blades: Geo[] = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    const g = new THREE.BoxGeometry(0.02, 1.15, 0.26);
    g.rotateY(0.35);
    g.translate(0, 0.95, 0);
    g.rotateX(a);
    g.translate(0.55, H + 0.4, 0);
    blades.push(solid(g, '#b9bcbd', 0.06, i));
  }
  const ring = new THREE.TorusGeometry(1.52, 0.03, 4, 28);
  ring.rotateY(Math.PI / 2);
  ring.translate(0.55, H + 0.4, 0);
  const head = merge([
    ...blades, solid(ring, STEEL),
    box(1.6, 0.18, 0.18, -0.3, H + 0.4, 0, '#5d6266', 0),
    box(0.04, 0.9, 1.3, -1.5, H + 0.5, 0, '#a33b2c', 0.03),       // tail vane
    box(0.2, 0.3, 0.3, 0.45, H + 0.4, 0, '#4b4f52', 0),
  ]);
  return { name: 'windpump', parts: [{ geometry: merge(legs), mat: 'trim' }, { geometry: head, mat: 'stone' }] };
}

/** A scarecrow: a post and crossbar, an old shirt stuffed with straw, a hat. */
export function scarecrow(): PropModel {
  const g = merge([
    box(0.08, 2.0, 0.08, 0, 1.0, 0, '#6b4a2b', 0.05),
    box(0.06, 0.06, 1.5, 0, 1.55, 0, '#6b4a2b', 0.05),
    box(0.3, 0.55, 0.55, 0, 1.35, 0, '#7a4f3a', 0.08),            // shirt
    box(0.14, 0.14, 1.2, 0, 1.55, 0, '#6f4836', 0.08),            // sleeves
    (() => { const s = new THREE.SphereGeometry(0.16, 8, 6); s.translate(0, 1.8, 0); return solid(s, '#c9ad62', 0.1); })(),
    cyl(0.28, 0.28, 0.03, 0, 1.93, 0, '#4a3b2a', 10),
    cyl(0.12, 0.14, 0.16, 0, 2.02, 0, '#4a3b2a', 10),
  ]);
  return { name: 'scarecrow', parts: [{ geometry: g, mat: 'stone' }] };
}

/** A fence post (0.12 square, 1.2 tall). */
export function fencePost(): PropModel {
  return { name: 'fencepost', parts: [{ geometry: merge([box(0.12, 1.2, 0.12, 0, 0.6, 0, '#6e5236', 0.12)]), mat: 'stone' }] };
}
/** Two rails, 1 m long along x (scaled to each panel). */
export function fenceRail(): PropModel {
  return { name: 'fencerail', parts: [{ geometry: merge([box(1, 0.11, 0.05, 0, 0.95, 0, '#7f6142', 0.08), box(1, 0.11, 0.05, 0, 0.5, 0, '#7f6142', 0.08)]), mat: 'stone' }] };
}

/** A clump of ripe wheat, ~0.9 m: stalks with ears, swaying. */
export function wheatClump(): PropModel {
  const r = rng(53), parts: Geo[] = [];
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2, d = r() * 0.16, h = 0.72 + r() * 0.24;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    const stalk = new THREE.BoxGeometry(0.012, h, 0.012);
    stalk.translate(x, h / 2, z);
    parts.push(solid(stalk, '#b9a052', 0.08, i));
    const ear = new THREE.BoxGeometry(0.03, 0.11, 0.03);
    ear.translate(x, h + 0.05, z);
    parts.push(solid(ear, '#d8bd6a', 0.1, i + 20));
  }
  const g = merge(parts);
  setSway(g, (v) => Math.max(0, v.y - 0.1) * 1.6);
  return { name: 'wheat', parts: [{ geometry: g, mat: 'foliage' }] };
}
/** A cabbage: a squashed ball of leaves, the outer ones paler and curled out. */
export function cabbage(): PropModel {
  const r = rng(59);
  const head = new THREE.IcosahedronGeometry(0.2, 1);
  head.scale(1, 0.8, 1);
  head.translate(0, 0.17, 0);
  const leaves: Geo[] = [solid(head, '#5f8a3e', 0.12, 2)];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + r() * 0.4;
    const l = new THREE.BoxGeometry(0.24, 0.02, 0.18);
    l.rotateZ(-0.5);
    l.translate(0.18, 0.1, 0);
    l.rotateY(a);
    leaves.push(solid(l, '#86a95a', 0.12, i));
  }
  return { name: 'cabbage', parts: [{ geometry: merge(leaves), mat: 'foliage' }] };
}

let FARM: ReturnType<typeof buildFarmProps> | null = null;
function buildFarmProps() {
  return {
    silo: silo(), tractor: tractor(), squarebale: squareBale(), roundbale: roundBale(), trough: trough(),
    windpump: windPump(), scarecrow: scarecrow(), post: fencePost(), rail: fenceRail(), wheat: wheatClump(), cabbage: cabbage(),
  };
}
/** Every farm prop, built once per session. */
export function getFarmProps() { return (FARM ??= buildFarmProps()); }
