/**
 * Port props: the shipping container, a gantry crane, a yard light tower, a
 * forklift, the gatehouse booth and its boom, a pallet stack and a bollard. Built
 * once in local space (standing on y = 0, front to +x), drawn through PropSet.
 */
import * as THREE from 'three';
import { box, colorFaces, merge, noise3, solid, type Geo, type PropModel } from './kit';

/** Container paints (instance colours on the 'paint' part). */
export const CONTAINER_PAINT = ['#9b3a2b', '#2c5d8a', '#3e7046', '#c2722c', '#7b7f84', '#d8d4c8', '#1f7f86'];

/** A 20-ft container, 6.06 × 2.59 × 2.44, long along x, doors on +x. The corrugated
 *  walls are ribs on a panel; the painted part is tinted per instance. */
export function container(): PropModel {
  const L = 6.06, H = 2.59, W = 2.44;
  const ribs: Geo[] = [];
  // Side walls: a panel and vertical ribs every 0.28 m.
  for (const s of [-1, 1]) {
    ribs.push(box(L - 0.2, H - 0.24, 0.04, 0, H / 2, s * (W / 2 - 0.04), '#ffffff', 0.02));
    for (let x = -L / 2 + 0.3; x < L / 2 - 0.2; x += 0.4) ribs.push(box(0.12, H - 0.26, 0.05, x, H / 2, s * (W / 2 - 0.01), '#e6e6e6', 0.03));
  }
  // The blind end (−x), the roof, the doors (+x) with their seams.
  ribs.push(box(0.04, H - 0.24, W - 0.2, -L / 2 + 0.04, H / 2, 0, '#ffffff', 0.02));
  for (let z = -W / 2 + 0.3; z < W / 2 - 0.2; z += 0.4) ribs.push(box(0.05, H - 0.26, 0.12, -L / 2 + 0.01, H / 2, z, '#e6e6e6', 0.03));
  ribs.push(box(L - 0.1, 0.05, W - 0.1, 0, H - 0.05, 0, '#f0f0f0', 0.02));
  ribs.push(box(0.05, H - 0.24, W / 2 - 0.12, L / 2 - 0.04, H / 2, W / 4, '#f4f4f4', 0.02));
  ribs.push(box(0.05, H - 0.24, W / 2 - 0.12, L / 2 - 0.04, H / 2, -W / 4, '#f4f4f4', 0.02));
  const paint = merge(ribs);
  // Frame: corner posts, top and bottom rails, the corner castings; locking bars on the doors.
  const steel = '#3a3c3e', frame: Geo[] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) frame.push(box(0.16, H, 0.16, sx * (L / 2 - 0.08), H / 2, sz * (W / 2 - 0.08), steel, 0.02));
  for (const y of [0.08, H - 0.08]) for (const sz of [-1, 1]) frame.push(box(L, 0.16, 0.12, 0, y, sz * (W / 2 - 0.06), steel, 0.02));
  for (const y of [0.08, H - 0.08]) for (const sx of [-1, 1]) frame.push(box(0.12, 0.16, W, sx * (L / 2 - 0.06), y, 0, steel, 0.02));
  for (const z of [-0.85, -0.35, 0.35, 0.85]) frame.push(box(0.05, H - 0.4, 0.04, L / 2 + 0.01, H / 2, z, '#56595c', 0));
  const trim = merge(frame);
  return { name: 'container', parts: [{ geometry: paint, mat: 'paint' }, { geometry: trim, mat: 'trim' }] };
}

/** The same box for phones: painted panels and the frame, no ribs (a tenth of the triangles). */
export function containerLow(): PropModel {
  const L = 6.06, H = 2.59, W = 2.44;
  const paint = merge([box(L - 0.12, H - 0.12, W - 0.12, 0, H / 2, 0, '#ffffff', 0.02)]);
  const steel = '#3a3c3e';
  const trim = merge([
    ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => box(0.16, H, 0.16, sx * (L / 2 - 0.08), H / 2, sz * (W / 2 - 0.08), steel, 0))),
    ...[0.08, H - 0.08].flatMap((y) => [-1, 1].map((sz) => box(L, 0.16, 0.12, 0, y, sz * (W / 2 - 0.06), steel, 0))),
    box(0.04, H - 0.4, 0.04, L / 2 + 0.01, H / 2, 0, '#56595c', 0),
  ]);
  return { name: 'container-low', parts: [{ geometry: paint, mat: 'paint' }, { geometry: trim, mat: 'trim' }] };
}

/**
 * A ship-to-shore gantry crane straddling two rails 6.5 m apart (legs at x ±3.25,
 * z ±6), its boom running out over the water to +x. Paint tints the steel.
 */
export function gantryCrane(): PropModel {
  const P: Geo[] = [], T: Geo[] = [];
  const legH = 26;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.push(box(1.2, legH, 1.2, sx * 3.25, legH / 2, sz * 6, '#ffffff', 0.02));
  // Portal beams and bracing.
  for (const sz of [-1, 1]) {
    P.push(box(7.7, 1.4, 1.2, 0, legH - 0.7, sz * 6, '#ffffff', 0.02));
    P.push(box(7.7, 0.8, 0.9, 0, 12, sz * 6, '#ffffff', 0.02));
  }
  for (const sx of [-1, 1]) P.push(box(1.0, 1.0, 13.2, sx * 3.25, 9, 0, '#ffffff', 0.02));
  // The boom: from the back-reach over the yard to the outreach over the water.
  P.push(box(52, 2.2, 2.6, 9, legH + 2.2, 3.4, '#ffffff', 0.02));
  P.push(box(52, 2.2, 2.6, 9, legH + 2.2, -3.4, '#ffffff', 0.02));
  for (let x = -16; x <= 34; x += 5) P.push(box(0.5, 0.5, 6.8, x, legH + 3.2, 0, '#ffffff', 0.02));
  // The A-frame and its stays.
  for (const sz of [-1, 1]) {
    P.push(box(1.0, 12, 1.0, 0, legH + 9, sz * 3.4, '#ffffff', 0.02));
    for (const [x0, x1] of [[0, 33], [0, -15]]) {
      const from = new THREE.Vector3(x0, legH + 15, sz * 3.4), to = new THREE.Vector3(x1, legH + 3.3, sz * 3.4);
      const len = from.distanceTo(to);
      const g = new THREE.BoxGeometry(len, 0.35, 0.35);
      g.rotateZ(Math.atan2(to.y - from.y, to.x - from.x));
      g.translate((from.x + to.x) / 2, (from.y + to.y) / 2, sz * 3.4);
      T.push(solid(g, '#4a4d50', 0.02));
    }
  }
  // Machinery house at the back, the trolley and the driver's cab under the boom.
  T.push(box(8, 4, 8, -11, legH + 5.4, 0, '#e4e1d8', 0.03));
  T.push(box(3.2, 1.6, 6.4, 14, legH + 0.6, 0, '#4a4d50', 0.02));
  T.push(box(2.4, 2.4, 2.6, 13.5, legH - 1.4, 2.4, '#e4e1d8', 0.02));
  // Hoist ropes and the spreader hanging over the quay.
  for (const sz of [-1.6, 1.6]) T.push(box(0.06, 16, 0.06, 14, legH - 8, sz, '#2a2a2a', 0));
  T.push(box(2.6, 0.4, 6.2, 14, legH - 16.2, 0, '#c9a227', 0.03));
  // Rail bogies at the foot of each leg.
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) T.push(box(1.6, 0.9, 3.2, sx * 3.25, 0.45, sz * 6, '#3a3c3e', 0.02));
  const glass = merge([box(2.42, 1.0, 2.62, 13.5, legH - 1.0, 2.4, '#6f9fb0', 0)]);
  return { name: 'crane', parts: [{ geometry: merge(P), mat: 'paint' }, { geometry: merge(T), mat: 'trim' }, { geometry: glass, mat: 'glass' }] };
}

/** A yard light tower: a tapering mast, a ring of floodlights at the top. */
export function lightTower(): PropModel {
  const mast = new THREE.CylinderGeometry(0.16, 0.34, 24, 8);
  mast.translate(0, 12, 0);
  const lamps: Geo[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const l = new THREE.BoxGeometry(0.6, 0.45, 0.2);
    l.rotateX(0.5);
    l.translate(0, 0, 0.8);
    l.rotateY(a);
    l.translate(0, 24.2, 0);
    lamps.push(solid(l, '#fff6d8', 0));
  }
  const frame = merge([solid(mast, '#8d9296', 0.02), box(2.0, 0.12, 2.0, 0, 24, 0, '#5d6266', 0.02), box(0.9, 0.5, 0.9, 0, 0.25, 0, '#9a968c', 0.03)]);
  return { name: 'lighttower', parts: [{ geometry: frame, mat: 'trim' }, { geometry: merge(lamps), mat: 'glass' }] };
}

/** A forklift, forks to +x: yellow body, counterweight, mast, overhead guard. */
export function forklift(): PropModel {
  const body = merge([
    box(1.7, 0.9, 1.2, -0.15, 0.75, 0, '#e0b020', 0.03),
    box(0.55, 0.8, 1.2, -0.95, 0.85, 0, '#c99a16', 0.03),        // counterweight
    box(0.5, 0.5, 0.6, 0.1, 1.45, 0, '#2c2c2c', 0.03),            // seat
  ]);
  const trim = merge([
    ...[-1, 1].flatMap((s) => [
      (() => { const w = new THREE.CylinderGeometry(0.32, 0.32, 0.25, 12); w.rotateX(Math.PI / 2); w.translate(0.45, 0.32, s * 0.5); return solid(w, '#222222'); })(),
      (() => { const w = new THREE.CylinderGeometry(0.26, 0.26, 0.22, 12); w.rotateX(Math.PI / 2); w.translate(-0.75, 0.26, s * 0.5); return solid(w, '#222222'); })(),
      box(0.08, 2.2, 0.08, 0.85, 1.1, s * 0.4, '#3a3a3a', 0),       // mast
      box(0.06, 1.3, 0.06, -0.7, 1.55, s * 0.55, '#3a3a3a', 0),     // guard posts
      box(0.06, 1.3, 0.06, 0.55, 1.55, s * 0.55, '#3a3a3a', 0),
      box(1.1, 0.05, 0.12, 1.45, 0.12, s * 0.3, '#4a4a4a', 0),      // forks
    ]),
    box(1.35, 0.06, 1.2, -0.08, 2.2, 0, '#3a3a3a', 0),
    box(0.1, 0.5, 0.95, 0.9, 0.45, 0, '#3a3a3a', 0),
  ]);
  return { name: 'forklift', parts: [{ geometry: body, mat: 'trim' }, { geometry: trim, mat: 'trim' }] };
}

/** The gatehouse: a little cabin with windows all round and a flat roof (2.2 square). */
export function booth(): PropModel {
  const g = merge([
    box(2.2, 1.0, 2.2, 0, 0.5, 0, '#d8d4c8', 0.03),
    ...[-1, 1].flatMap((s) => [box(0.12, 1.4, 0.12, s * 1.04, 1.7, 1.04, '#d8d4c8', 0), box(0.12, 1.4, 0.12, s * 1.04, 1.7, -1.04, '#d8d4c8', 0)]),
    box(2.6, 0.2, 2.6, 0, 2.5, 0, '#4b5157', 0.02),
    box(2.3, 0.12, 2.3, 0, 2.35, 0, '#1f5f8b', 0),
  ]);
  const glass = merge([box(2.1, 1.35, 2.1, 0, 1.7, 0, '#7da7b8', 0)]);
  return { name: 'booth', parts: [{ geometry: g, mat: 'stone' }, { geometry: glass, mat: 'glass' }] };
}

/** A boom barrier: a post and a striped arm across 7 m of road (along z). */
export function boomGate(): PropModel {
  const arm: Geo[] = [];
  for (let i = 0; i < 9; i++) arm.push(box(0.1, 0.1, 0.75, 0, 1.0, -3.2 + i * 0.75, i % 2 ? '#e8e4da' : '#b62a22', 0));
  const g = merge([box(0.35, 1.1, 0.35, 0, 0.55, 3.75, '#e0b020', 0.03), ...arm]);
  return { name: 'boom', parts: [{ geometry: g, mat: 'stone' }] };
}

/** A unit pallet stack (1 × 1 × 1, scaled to its box): the timber pallet under
 *  shrink-wrapped goods. */
export function palletStack(): PropModel {
  const wrap = new THREE.BoxGeometry(0.96, 0.86, 0.96, 3, 3, 3);
  wrap.translate(0, 0.57, 0);
  const g = merge([
    box(1, 0.04, 1, 0, 0.13, 0, '#a07a4a', 0.06),
    ...[-0.42, 0, 0.42].map((z) => box(1, 0.08, 0.12, 0, 0.06, z, '#8a6a40', 0.06)),
    colorFaces(wrap, (out, p) => { out.set('#c9cfd2').multiplyScalar(0.86 + noise3(p.x * 5, p.y * 5, p.z * 5) * 0.2); }),
  ]);
  return { name: 'pallets', parts: [{ geometry: g, mat: 'stone' }] };
}

/** A mooring bollard: a squat iron post with a cap. */
export function bollard(): PropModel {
  const post = new THREE.CylinderGeometry(0.2, 0.24, 0.62, 10); post.translate(0, 0.31, 0);
  const cap = new THREE.CylinderGeometry(0.3, 0.26, 0.12, 10); cap.translate(0, 0.68, 0);
  return { name: 'bollard', parts: [{ geometry: merge([solid(post, '#2b2d2f', 0.03), solid(cap, '#2b2d2f', 0.03)]), mat: 'trim' }] };
}

let PORT: ReturnType<typeof buildPortProps> | null = null;
function buildPortProps() {
  return {
    container: container(), containerLow: containerLow(), crane: gantryCrane(), lighttower: lightTower(), forklift: forklift(),
    booth: booth(), boom: boomGate(), pallets: palletStack(), bollard: bollard(),
  };
}
/** Every port prop, built once per session. */
export function getPortProps() { return (PORT ??= buildPortProps()); }
