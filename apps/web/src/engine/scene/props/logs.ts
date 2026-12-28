/**
 * Fallen logs and the concrete road barrier.
 *
 * Log, local space: a log along +X, LOG_LEN long and LOG_D thick, lying on y = 0, built
 * at a real size so the bark and branch stubs keep their proportions; a placement
 * scales it by (length / LOG_LEN, height / LOG_D, height / LOG_D), close to 1. Ridged bark, a slight bow, a cut end showing
 * growth rings, a ragged snapped end, a couple of branch stubs, moss along its back.
 *
 * Barrier, local space: a UNIT jersey barrier along +X (1 long, 1 thick at the foot,
 * 1 tall), scaled per placement. Chamfered concrete, dirty at the foot, chipped,
 * with reflective red and white bands.
 */
import * as THREE from 'three';
import { alignY, colorFaces, displace, merge, noise3, rng, smooth, solid, type Geo, type PropModel } from './kit';

const BARK = new THREE.Color('#5b4430'), BARK_DARK = new THREE.Color('#3a2b1f');
const WOOD = new THREE.Color('#c9a46c'), WOOD_RING = new THREE.Color('#a77f4c'), MOSS = new THREE.Color('#58702d');

export const LOG_LEN = 3.6, LOG_D = 0.64;

export function fallenLog(seed: number): PropModel {
  const unit = fallenLogUnit(seed);
  for (const p of unit.parts) { p.geometry.scale(LOG_LEN, LOG_D, LOG_D); p.geometry.computeBoundingBox(); p.geometry.computeBoundingSphere(); }
  return unit;
}

/** Built in unit space (the shapes below are easiest to think about there), stubs
 *  pre-squashed so they come out round once stretched to LOG_LEN. */
function fallenLogUnit(seed: number): PropModel {
  const r = rng(seed);
  const segs = 14;
  const body = new THREE.CylinderGeometry(0.5, 0.5, 1, segs, 10, true);
  body.rotateZ(-Math.PI / 2); // along +X: y → x
  const snap = r() < 0.5 ? 1 : -1; // which end snapped (the other is a clean cut)
  displace(body, (v) => {
    const ang = Math.atan2(v.z, v.y);
    const ridge = 1 + Math.abs(Math.sin(ang * 7 + noise3(v.x * 3, ang, seed) * 2)) * 0.06 - 0.03;
    const taper = 1 - (v.x + 0.5) * 0.12;
    v.y *= ridge * taper; v.z *= ridge * taper;
    // The snapped end is splintered: its edge ring juts in and out.
    if (Math.sign(v.x) === snap && Math.abs(v.x) > 0.49) v.x += snap * (noise3(ang * 4, seed, 0) - 0.35) * 0.12;
    v.y += 0.5 - Math.sin((v.x + 0.5) * Math.PI) * 0.03; // lie on the ground, bowed a touch
  });
  const parts: Geo[] = [colorFaces(body, (out, p, n) => {
    const ang = Math.atan2(p.z, p.y - 0.5);
    out.copy(BARK_DARK).lerp(BARK, noise3(ang * 3, p.x * 2 + seed, 0));
    out.multiplyScalar(0.7 + Math.max(0, n.y) * 0.35);
    out.multiplyScalar(0.9 + Math.abs(Math.sin(ang * 7)) * 0.15);
    const moss = smooth(0.4, 0.9, n.y) * smooth(0.4, 0.65, noise3(p.x * 3 + seed, p.z * 3, 1));
    if (moss > 0) out.lerp(MOSS, moss * 0.8);
  })];
  // The clean end: rings of heartwood and sapwood, a bark rim.
  const cap = new THREE.CircleGeometry(0.49, segs * 2, 0, Math.PI * 2);
  cap.rotateY(snap === 1 ? -Math.PI / 2 : Math.PI / 2);
  cap.translate(-snap * 0.5 * (1 + 0.001), 0.5, 0);
  const capTaper = 1 - (-snap * 0.5 + 0.5) * 0.12;
  displace(cap, (v) => { v.y = 0.5 + (v.y - 0.5) * capTaper; v.z *= capTaper; });
  parts.push(colorFaces(cap, (out, p) => {
    const rr = Math.hypot(p.y - 0.5, p.z) / 0.5;
    out.copy(WOOD).lerp(WOOD_RING, 0.5 + 0.5 * Math.sin(rr * 26 + noise3(p.y * 6, p.z * 6, seed) * 2));
    if (rr > 0.86) out.copy(BARK_DARK);
    out.multiplyScalar(0.95 - rr * 0.15);
  }));
  // The snapped end, closed with a jagged darker face.
  const brokenTaper = 1 - (snap * 0.47 + 0.5) * 0.12;
  const broken = new THREE.CircleGeometry(0.5, segs, 0, Math.PI * 2);
  broken.rotateY(snap === 1 ? Math.PI / 2 : -Math.PI / 2);
  broken.translate(snap * 0.47, 0.5, 0);
  displace(broken, (v) => { v.x += snap * (noise3(v.y * 9, v.z * 9, seed) - 0.5) * 0.12; v.y = 0.5 + (v.y - 0.5) * brokenTaper; v.z *= brokenTaper; });
  parts.push(solid(broken, '#8a6a45', 0.25, seed));
  // Branch stubs.
  for (let i = 0; i < 2; i++) {
    const x = -0.3 + r() * 0.6, a = -0.4 + r() * 1.6;
    const dir = new THREE.Vector3(0.25, Math.cos(a), Math.sin(a)).normalize();
    const stub = new THREE.CylinderGeometry(0.035, 0.08, 0.32, 6, 1, false);
    stub.translate(0, 0.16, 0);
    const g = alignY(stub, new THREE.Vector3(0, 0.5 + dir.y * 0.4, dir.z * 0.4), dir);
    g.scale(LOG_D / LOG_LEN, 1, 1); // undo the length stretch to come
    g.translate(x, 0, 0);
    parts.push(solid(g, '#4a3826', 0.1, seed + i));
  }
  return { name: `log-${seed}`, parts: [{ geometry: merge(parts), mat: 'stone' }] };
}

const CONCRETE = new THREE.Color('#bdb8ac'), GRIME = new THREE.Color('#7d7468');

export function jerseyBarrier(seed: number): PropModel {
  const r = rng(seed);
  // Profile in (z, y): wide foot, the steep "safety shape" face, narrow chamfered top.
  const s = new THREE.Shape();
  const pts: [number, number][] = [[-0.5, 0], [0.5, 0], [0.5, 0.08], [0.24, 0.33], [0.16, 0.95], [0.12, 1], [-0.12, 1], [-0.16, 0.95], [-0.24, 0.33], [-0.5, 0.08]];
  s.moveTo(...pts[0]); for (const p of pts.slice(1)) s.lineTo(...p); s.closePath();
  const body = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.02, bevelSegments: 1, steps: 4 });
  body.translate(0, 0, -0.5);
  body.rotateY(Math.PI / 2); // length along X
  displace(body, (v) => { // a few knocks out of the edges
    if (v.y > 0.9 && noise3(v.x * 6, seed, 0) > 0.72) v.y -= 0.04;
  });
  const parts: Geo[] = [colorFaces(body, (out, p, n) => {
    out.copy(CONCRETE).multiplyScalar(0.9 + noise3(p.x * 8, p.y * 8, p.z * 8 + seed) * 0.15);
    out.lerp(GRIME, smooth(0.35, 0, p.y) * 0.7 + smooth(0.55, 0.85, noise3(p.x * 2, p.y * 3, seed)) * 0.25);
    out.multiplyScalar(0.9 + Math.max(0, n.y) * 0.12 + (r() - 0.5) * 0.04);
  })];
  // Reflective bands on both faces of the upper part.
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 0.25;
    for (const side of [-1, 1]) {
      const band = new THREE.BoxGeometry(0.12, 0.14, 0.012);
      band.rotateX(-side * 0.128); // lie flat on the sloped face
      band.translate(x, 0.66, side * 0.212);
      parts.push(solid(band, i % 2 ? '#e4e1d6' : '#b8322a', 0.03, seed + i));
    }
  }
  return { name: `barrier-${seed}`, parts: [{ geometry: merge(parts), mat: 'stone' }] };
}

let LOGS: PropModel[] | null = null, BARRIERS: PropModel[] | null = null;
export function getLogs(): PropModel[] { return (LOGS ??= [fallenLog(3), fallenLog(14)]); }
export function getBarriers(): PropModel[] { return (BARRIERS ??= [jerseyBarrier(7)]); }
