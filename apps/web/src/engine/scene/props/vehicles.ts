/**
 * Abandoned vehicles. Local space: built at their REAL size, front toward +X, wheels
 * on y = 0, centred on the origin. Each is three parts:
 *   paint — the bodywork, white in the vertex colours so the instance colour paints it
 *           (one geometry, any number of differently coloured cars);
 *   trim  — everything that keeps its own colour: tyres, rims, bumpers, lights, the
 *           cargo box;
 *   glass — the windows.
 *
 * The shapes are made to sit on the mission's collision boxes (campaign.ts `car()` and
 * `truck()`): a sedan is a 4.4 × 1.9 body to 1.0 m with a 2.2 m cabin to 1.45 m; the
 * box truck is 6.2 × 2.4, cargo box to 2.6 m, cab to 1.85 m.
 */
import * as THREE from 'three';
import { box, colorFaces, merge, noise3, rng, smooth, solid, type Geo, type PropModel } from './kit';

type P2 = [number, number];

/** Extrude a side profile (x, y) across the car's width (z), centred. */
function profile(points: P2[], width: number, bevel = 0.04, arches: { x: number; r: number; y: number }[] = []): Geo {
  const s = new THREE.Shape();
  s.moveTo(...points[0]);
  for (const p of points.slice(1)) s.lineTo(...p);
  // Close along the bottom, front to back, cutting the wheel arches.
  const yb = points[0][1];
  for (const a of [...arches].sort((m, n) => n.x - m.x)) {
    s.lineTo(a.x + a.r, yb);
    s.absarc(a.x, a.y, a.r, 0, Math.PI, false);
    s.lineTo(a.x - a.r, yb);
  }
  s.closePath();
  const depth = width - bevel * 2;
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 10 });
  g.translate(0, 0, -depth / 2);
  return g;
}

/** A flat quad from four corners (counter-clockwise seen from the front). */
function quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): Geo {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a.toArray(), ...b.toArray(), ...c.toArray(), ...a.toArray(), ...c.toArray(), ...d.toArray()], 3));
  return g;
}

/** A window pane lying on a sloped cabin face from `p0` to `p1` (side profile), offset
 *  outward from it, `w` wide. */
function slopedPane(p0: P2, p1: P2, w: number, inset: number, lift = 0.012): Geo {
  const a = new THREE.Vector2(...p0), b = new THREE.Vector2(...p1);
  const dir = b.clone().sub(a).normalize();
  let n = new THREE.Vector2(-dir.y, dir.x);
  // Outward = away from the cabin's middle (x≈0, y≈1.1).
  if (n.dot(a.clone().sub(new THREE.Vector2(0, 1.1))) < 0) n = n.negate();
  const s = a.clone().addScaledVector(dir, inset).addScaledVector(n, lift);
  const e = b.clone().addScaledVector(dir, -inset).addScaledVector(n, lift);
  const v = (p: THREE.Vector2, z: number) => new THREE.Vector3(p.x, p.y, z);
  const g = quad(v(s, -w / 2), v(e, -w / 2), v(e, w / 2), v(s, w / 2));
  g.computeVertexNormals();
  // Face outward whichever way the corners wound.
  const nrm = new THREE.Vector3().fromBufferAttribute(g.attributes.normal as THREE.BufferAttribute, 0);
  if (nrm.x * n.x + nrm.y * n.y < 0) g.scale(1, 1, -1);
  return g;
}

/** Glass: dark, catching the sky toward the top. */
function glassColor(geo: Geo, top: number, bottom: number, sooty = false): Geo {
  const lo = new THREE.Color(sooty ? '#0d0d0e' : '#1b252d'), hi = new THREE.Color(sooty ? '#1c1a18' : '#5d7286');
  return colorFaces(geo, (out, p, n) => { out.copy(lo).lerp(hi, smooth(bottom, top, p.y) * (0.5 + Math.max(0, n.y) * 0.5)); });
}

/** Bodywork mask: white, grimier toward the sills, a little sun on upward faces. */
function paintMask(geo: Geo, seed: number, burnt = false): Geo {
  const r = rng(seed);
  const soot = new THREE.Color('#2a2420'), rust = new THREE.Color('#6b3a22');
  return colorFaces(geo, (out, p, n) => {
    if (burnt) {
      out.copy(soot).lerp(rust, smooth(0.45, 0.75, noise3(p.x * 2.2, p.y * 3, p.z * 2.2 + seed)) * 0.85);
      out.multiplyScalar(0.8 + r() * 0.3);
      return;
    }
    const k = 0.62 + smooth(0.35, 0.85, p.y) * 0.3 + Math.max(0, n.y) * 0.08;
    const grime = smooth(0.55, 0.8, noise3(p.x * 1.7 + seed, p.y * 4, p.z * 1.7)) * smooth(0.95, 0.4, p.y) * 0.25;
    out.setScalar(k * (1 - grime) * (0.97 + r() * 0.05));
  });
}

function wheel(x: number, y: number, z: number, r: number, w: number, seed: number, opts: { flat?: boolean; burnt?: boolean } = {}): Geo[] {
  const side = Math.sign(z) || 1;
  const tyre = new THREE.CylinderGeometry(r, r, w, 18, 1, false);
  tyre.rotateX(Math.PI / 2);
  if (opts.flat) { tyre.scale(1, 0.82, 1.12); tyre.translate(0, -r * 0.09, 0); }
  tyre.translate(x, y, z);
  const rim = new THREE.CylinderGeometry(r * 0.6, r * 0.6, 0.02, 12);
  rim.rotateX(Math.PI / 2); rim.translate(x, y - (opts.flat ? r * 0.12 : 0), z + side * (w / 2 + 0.005));
  const hub = new THREE.CylinderGeometry(r * 0.17, r * 0.2, 0.05, 8);
  hub.rotateX(Math.PI / 2); hub.translate(x, y - (opts.flat ? r * 0.12 : 0), z + side * (w / 2 + 0.02));
  return [
    colorFaces(tyre, (out, _p, n) => out.set(opts.burnt ? '#0c0b0a' : '#1a1a1c').multiplyScalar(0.85 + Math.abs(n.z) * 0.25)),
    solid(rim, opts.burnt ? '#3a2e26' : '#62666c', 0.05, seed),
    solid(hub, opts.burnt ? '#211c19' : '#3a3d42', 0, seed),
  ];
}

const SEDAN_BODY: P2[] = [
  [-2.2, 0.3], [-2.2, 0.68], [-2.16, 0.84], [-2.0, 0.93], [-1.25, 0.96],
  [1.2, 0.95], [1.95, 0.86], [2.16, 0.76], [2.21, 0.56], [2.2, 0.3],
];
const SEDAN_ARCHES = [{ x: 1.42, y: 0.3, r: 0.44 }, { x: -1.42, y: 0.3, r: 0.44 }];
const CABIN: P2[] = [[-1.28, 0.93], [-0.82, 1.39], [0.48, 1.42], [1.22, 0.93]];

export function sedan(seed: number, kind: 'clean' | 'abandoned' | 'burnt' = 'clean'): PropModel {
  const r = rng(seed);
  const burnt = kind === 'burnt', abandoned = kind === 'abandoned';
  const paint: Geo[] = [], trim: Geo[] = [], glass: Geo[] = [];
  const W = 1.9;
  // Bodywork: the lower body with real wheel arches, the cabin, the B-pillar.
  paint.push(paintMask(profile(SEDAN_BODY, W, 0.05, SEDAN_ARCHES), seed, burnt));
  paint.push(paintMask(profile(CABIN, 1.58, 0.03), seed + 1, burnt));
  paint.push(paintMask(new THREE.BoxGeometry(0.08, 0.44, 1.66).translate(-0.17, 1.17, 0), seed + 2, burnt));
  // Windows: side glass is the cabin's outline inset, a hair wider than the cabin;
  // windscreen and rear screen lie on its slopes.
  if (!burnt) {
    const side = profile([[-1.12, 0.98], [-0.78, 1.34], [0.44, 1.37], [1.06, 0.98]], 1.655, 0);
    glass.push(glassColor(side, 1.37, 0.98));
    glass.push(glassColor(slopedPane(CABIN[2], CABIN[3], 1.42, 0.05), 1.4, 0.95));
    glass.push(glassColor(slopedPane(CABIN[0], CABIN[1], 1.42, 0.06), 1.38, 0.95));
  } else {
    // Burnt out: the glass is gone, only soot-black openings.
    const side = profile([[-1.12, 0.98], [-0.78, 1.34], [0.44, 1.37], [1.06, 0.98]], 1.655, 0);
    trim.push(glassColor(side, 1.37, 0.98, true));
    trim.push(glassColor(slopedPane(CABIN[2], CABIN[3], 1.42, 0.05), 1.4, 0.95, true));
    trim.push(glassColor(slopedPane(CABIN[0], CABIN[1], 1.42, 0.06), 1.38, 0.95, true));
  }
  const dark = burnt ? '#1d1a18' : '#232427', chrome = burnt ? '#3a3330' : '#b9bcc0';
  // Underside and wheel wells (so you never see daylight through the arches).
  trim.push(box(3.7, 0.16, 1.62, 0, 0.3, 0, '#141416'));
  for (const a of SEDAN_ARCHES) trim.push(box(0.9, 0.46, 1.5, a.x, 0.52, 0, '#121214'));
  // Bumpers, grille, lights, plates.
  trim.push(box(0.16, 0.2, 1.86, 2.2, 0.42, 0, dark, 0.04, seed), box(0.16, 0.2, 1.86, -2.2, 0.42, 0, dark, 0.04, seed + 1));
  trim.push(box(0.03, 0.15, 0.86, 2.215, 0.64, 0, '#141517'), box(0.035, 0.025, 0.86, 2.22, 0.7, 0, chrome));
  if (!burnt) for (const z of [-0.63, 0.63]) {
    trim.push(box(0.05, 0.11, 0.34, 2.18, 0.73, z, '#f1ead0', 0));
    trim.push(box(0.05, 0.12, 0.36, -2.19, 0.78, z, '#9c2219', 0));
  }
  trim.push(box(0.02, 0.11, 0.36, 2.29, 0.44, 0, burnt ? '#3a3330' : '#e8e4d8', 0), box(0.02, 0.11, 0.36, -2.29, 0.44, 0, burnt ? '#3a3330' : '#e8e4d8', 0));
  // Mirrors, door handles, door seams, a chrome sill line, the exhaust.
  for (const s of [-1, 1]) {
    trim.push(box(0.16, 0.1, 0.12, 0.92, 1.03, s * 0.99, dark));
    trim.push(box(0.12, 0.03, 0.02, 0.22, 0.86, s * 0.962, chrome, 0), box(0.12, 0.03, 0.02, -0.62, 0.86, s * 0.962, chrome, 0));
    for (const x of [0.66, -0.17, -0.98]) trim.push(box(0.012, x === -0.98 ? 0.3 : 0.46, 0.01, x, x === -0.98 ? 0.8 : 0.7, s * 0.958, '#111214', 0));
    trim.push(box(2.3, 0.025, 0.012, -0.05, 0.955, s * 0.8, chrome, 0));
  }
  const ex = new THREE.CylinderGeometry(0.035, 0.035, 0.2, 8); ex.rotateZ(Math.PI / 2); ex.translate(-2.25, 0.27, 0.55);
  trim.push(solid(ex, '#4a4440', 0));
  // Wheels. Abandoned cars have a flat; a burnt one sits on its rims' remains.
  const flatIdx = abandoned ? Math.floor(r() * 4) : -1;
  let wi = 0;
  for (const a of SEDAN_ARCHES) for (const s of [-1, 1]) {
    trim.push(...wheel(a.x, 0.34, s * 0.8, 0.34, 0.24, seed + wi, { flat: wi === flatIdx, burnt }));
    wi++;
  }
  // Abandoned: the driver's door hangs open on its hinge.
  if (abandoned) {
    const door = profile([[0, 0.42], [0, 0.93], [-0.8, 0.94], [-0.8, 0.42]], 0.07, 0.01);
    door.translate(0, 0, 0);
    const hinge = new THREE.Matrix4().makeRotationY(0.75);
    door.applyMatrix4(hinge);
    door.translate(0.66, 0, 1.0);
    paint.push(paintMask(door, seed + 9));
    const win = profile([[-0.04, 0.97], [-0.04, 1.32], [-0.62, 1.34], [-0.76, 0.97]], 0.02, 0);
    win.applyMatrix4(hinge); win.translate(0.66, 0, 1.0);
    glass.push(glassColor(win, 1.34, 0.97));
    // and the opening it left: a dark doorway on the body side
    trim.push(box(0.8, 0.5, 0.01, 0.26, 0.68, 0.962, '#0f1011', 0));
  }
  const parts: PropModel['parts'] = [{ geometry: merge(paint), mat: 'paint' }, { geometry: merge(trim), mat: 'trim' }];
  if (glass.length) parts.push({ geometry: merge(glass), mat: 'glass' });
  return { name: `sedan-${kind}-${seed}`, parts };
}

const CARGO = new THREE.Color('#d2cfc6'), CARGO_GRIME = new THREE.Color('#8a8271');

export function boxTruck(seed: number): PropModel {
  const L = 6.2, W = 2.4;
  const paint: Geo[] = [], trim: Geo[] = [], glass: Geo[] = [];
  // The cargo box (its own off-white, so it's trim, not paint): grime runs down it.
  const cx = -L * 0.16, cl = L * 0.68;
  const cargo = new THREE.BoxGeometry(cl, 1.78, W, 8, 4, 4).translate(cx, 1.71, 0);
  trim.push(colorFaces(cargo, (out, p, n) => {
    const streak = noise3(p.x * 3.1 + seed, 0, p.z * 3.1);
    out.copy(CARGO).lerp(CARGO_GRIME, smooth(1.6, 0.85, p.y) * 0.6 + smooth(0.6, 0.85, streak) * smooth(2.6, 1.2, p.y) * 0.35);
    out.multiplyScalar(0.92 + Math.max(0, n.y) * 0.1);
  }));
  for (const s of [-1, 1]) {
    // ribs, rails and a faded company stripe on both sides
    for (let x = cx - cl / 2 + 0.25; x < cx + cl / 2 - 0.1; x += 0.6) trim.push(box(0.05, 1.7, 0.03, x, 1.72, s * (W / 2 + 0.012), '#a9a69c', 0.02));
    trim.push(box(cl, 0.07, 0.05, cx, 0.86, s * (W / 2 + 0.02), '#6b6a66'), box(cl, 0.06, 0.04, cx, 2.58, s * (W / 2 + 0.015), '#9c998f'));
    trim.push(box(cl * 0.9, 0.14, 0.01, cx, 1.62, s * (W / 2 + 0.03), '#8e2a22', 0.06, seed));
  }
  // Rear doors: the seam, hinges, lock rods.
  const back = cx - cl / 2;
  trim.push(box(0.02, 1.7, 0.02, back - 0.01, 1.72, 0, '#4a4844', 0));
  for (const z of [-1.1, 1.1]) for (const y of [1.1, 1.7, 2.3]) trim.push(box(0.04, 0.06, 0.12, back - 0.02, y, z, '#55534e', 0));
  for (const z of [-0.35, 0.35]) {
    const rod = new THREE.CylinderGeometry(0.018, 0.018, 1.7, 6).translate(back - 0.04, 1.72, z);
    trim.push(solid(rod, '#8e8c86', 0));
  }
  trim.push(box(0.1, 0.12, 2.2, back - 0.1, 0.48, 0, '#2b2b2d'));           // underride bar
  // Chassis, fuel tank, step.
  trim.push(box(L - 0.3, 0.24, 1.1, 0, 0.62, 0, '#1c1c1e'));
  const tank = new THREE.CylinderGeometry(0.22, 0.22, 0.9, 12); tank.rotateZ(Math.PI / 2); tank.translate(0.55, 0.62, 0.95);
  trim.push(solid(tank, '#a3a6aa', 0.02));
  // The cab: a side profile with a sloped windscreen and a front wheel arch.
  const CAB: P2[] = [[1.18, 0.6], [1.18, 1.86], [2.72, 1.84], [2.98, 1.25], [3.12, 1.15], [3.1, 0.6]];
  paint.push(paintMask(profile(CAB, 2.24, 0.04, [{ x: 2.3, y: 0.6, r: 0.52 }]), seed));
  trim.push(box(0.9, 0.5, 2.0, 2.3, 0.78, 0, '#121214'));                   // wheel well
  glass.push(glassColor(slopedPane([2.72, 1.84], [2.98, 1.25], 2.0, 0.06), 1.84, 1.25));
  glass.push(glassColor(profile([[1.8, 1.26], [1.8, 1.74], [2.64, 1.74], [2.86, 1.26]], 2.31, 0), 1.74, 1.26));
  // Grille, bumper, lights, mirrors on arms, steps.
  trim.push(box(0.18, 0.3, 2.32, 3.18, 0.56, 0, '#2a2b2e'));
  trim.push(box(0.03, 0.34, 1.2, 3.13, 0.9, 0, '#151618'));
  for (const y of [0.8, 0.9, 1.0]) trim.push(box(0.035, 0.025, 1.2, 3.14, y, 0, '#b9bcc0', 0));
  for (const s of [-1, 1]) {
    trim.push(box(0.05, 0.16, 0.36, 3.12, 0.92, s * 0.86, '#f1ead0', 0));
    const arm = new THREE.CylinderGeometry(0.015, 0.015, 0.3, 5); arm.rotateX(Math.PI / 2); arm.translate(2.7, 1.55, s * 1.25);
    trim.push(solid(arm, '#2a2b2e', 0), box(0.06, 0.34, 0.16, 2.7, 1.52, s * 1.4, '#1f2023'));
    trim.push(box(0.5, 0.05, 0.22, 1.6, 0.52, s * 1.18, '#3a3b3e'));
  }
  // Wheels: a single front axle, tandem duals at the back.
  for (const s of [-1, 1]) {
    trim.push(...wheel(2.3, 0.45, s * 1.02, 0.45, 0.3, seed));
    for (const x of [-1.65, -2.45]) trim.push(...wheel(x, 0.45, s * 1.02, 0.45, 0.34, seed + 3));
  }
  return { name: `truck-${seed}`, parts: [{ geometry: merge(paint), mat: 'paint' }, { geometry: merge(trim), mat: 'trim' }, { geometry: merge(glass), mat: 'glass' }] };
}

let SEDANS: PropModel[] | null = null, TRUCKS: PropModel[] | null = null;
/** Sedan variants: intact, abandoned (door open, a flat), burnt out. */
export function getSedans(): PropModel[] { return (SEDANS ??= [sedan(2, 'clean'), sedan(9, 'abandoned'), sedan(16, 'burnt')]); }
export function getTrucks(): PropModel[] { return (TRUCKS ??= [boxTruck(50)]); }

/** Paint colours a car can be (the instance colour on the 'paint' part). */
export const CAR_PAINT = ['#8a3a32', '#3f6481', '#c9b98f', '#5f6b44', '#7a7f86', '#a8573a', '#d8d6cf', '#2d2f33'];
export const TRUCK_PAINT = ['#3f6481', '#d8d6cf', '#8a3a32', '#41553a'];
