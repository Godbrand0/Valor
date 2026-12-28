/**
 * Street furniture: lamps, tree planters, benches, bins, hydrants, bus shelters and
 * traffic lights. Each is a PropModel (scene/props/kit) built once, local space,
 * standing on y = 0 and FACING +z (the street side), drawn through PropSet so a
 * whole town of them costs a handful of draw calls.
 */
import * as THREE from 'three';
import { box, colorFaces, merge, solid, type Geo, type PropModel } from './kit';

const IRON = '#2c3034', STEEL = '#6f757b', CONCRETE = '#a39e93', WOOD = '#8a5d36';

function cyl(rTop: number, rBot: number, h: number, x: number, y: number, z: number, hex: string, seg = 10): Geo {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg);
  g.translate(x, y, z);
  return solid(g, hex, 0.03);
}

/** A modern street lamp: tapered pole on a plinth, an arm out over the road, a slim head. */
function lamp(): PropModel {
  const body = merge([
    cyl(0.16, 0.2, 0.5, 0, 0.25, 0, IRON),
    cyl(0.055, 0.085, 4.3, 0, 2.6, 0, IRON),
    box(0.07, 0.07, 1.25, 0, 4.66, 0.6, IRON, 0.02),
    box(0.26, 0.1, 0.62, 0, 4.62, 1.25, IRON, 0.02),
  ]);
  const lens = new THREE.BoxGeometry(0.2, 0.02, 0.52);
  lens.translate(0, 4.56, 1.25);
  return { name: 'lamp', parts: [{ geometry: body, mat: 'trim' }, { geometry: merge([solid(lens, '#fff3cf', 0)]), mat: 'glass' }] };
}

/** A square concrete planter with soil; the tree itself is a broadleaf prop. */
function planter(): PropModel {
  const g = merge([
    box(1.15, 0.5, 1.15, 0, 0.25, 0, CONCRETE, 0.04),
    box(0.95, 0.04, 0.95, 0, 0.5, 0, '#4a3a2a', 0.1),
  ]);
  return { name: 'planter', parts: [{ geometry: g, mat: 'stone' }] };
}

/** A park bench: iron ends, timber seat and back slats. */
function bench(): PropModel {
  const iron = merge([-0.75, 0.75].flatMap((x) => [
    box(0.06, 0.45, 0.5, x, 0.225, 0, IRON, 0.02),
    box(0.06, 0.5, 0.06, x, 0.7, -0.22, IRON, 0.02),
  ]));
  const slats = merge([
    ...[-0.16, 0, 0.16].map((z) => box(1.7, 0.04, 0.12, 0, 0.46, z, WOOD, 0.08)),
    ...[0.62, 0.8].map((y) => box(1.7, 0.1, 0.035, 0, y, -0.24, WOOD, 0.08)),
  ]);
  return { name: 'bench', parts: [{ geometry: iron, mat: 'trim' }, { geometry: slats, mat: 'stone' }] };
}

function bin(): PropModel {
  const g = merge([
    cyl(0.26, 0.24, 0.86, 0, 0.43, 0, '#2f4a3a', 12),
    cyl(0.28, 0.28, 0.07, 0, 0.9, 0, '#25392d', 12),
    box(0.2, 0.08, 0.04, 0, 0.78, 0.26, '#1c2a22', 0),
  ]);
  return { name: 'bin', parts: [{ geometry: g, mat: 'trim' }] };
}

function hydrant(): PropModel {
  const red = '#a3271f';
  const g = merge([
    cyl(0.14, 0.16, 0.08, 0, 0.04, 0, red),
    cyl(0.11, 0.12, 0.5, 0, 0.32, 0, red),
    (() => { const s = new THREE.SphereGeometry(0.11, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2); s.translate(0, 0.57, 0); return solid(s, red); })(),
    cyl(0.03, 0.03, 0.06, 0, 0.69, 0, '#c9a227'),
    (() => { const n = new THREE.CylinderGeometry(0.05, 0.05, 0.34, 8); n.rotateZ(Math.PI / 2); n.translate(0, 0.4, 0); return solid(n, red); })(),
    (() => { const n = new THREE.CylinderGeometry(0.06, 0.06, 0.12, 8); n.rotateX(Math.PI / 2); n.translate(0, 0.38, 0.12); return solid(n, '#c9a227'); })(),
  ]);
  return { name: 'hydrant', parts: [{ geometry: g, mat: 'stone' }] };
}

/** A bus shelter: steel frame, glass back and sides, a flat roof, a bench and an ad panel. */
function busStop(): PropModel {
  const W = 3.6, D = 1.5, H = 2.45;
  const frame = merge([
    ...[-W / 2, W / 2].flatMap((x) => [-D / 2 + 0.05, D / 2 - 0.05].map((z) => box(0.07, H, 0.07, x, H / 2, z, STEEL, 0.02))),
    box(W + 0.3, 0.09, D + 0.35, 0, H + 0.045, 0.05, '#3b4045', 0.02),
    box(W, 0.06, 0.06, 0, H - 0.1, -D / 2 + 0.05, STEEL, 0.02),
    box(2.4, 0.05, 0.36, -0.4, 0.46, -D / 2 + 0.3, STEEL, 0.03),
    ...[-1.4, 0.6].map((x) => box(0.05, 0.44, 0.3, x, 0.22, -D / 2 + 0.3, STEEL, 0.02)),
  ]);
  const ad = merge([
    box(0.08, 1.7, 1.2, W / 2 - 0.04, 1.15, -0.1, '#26292c', 0.01),
    (() => {
      const g = new THREE.BoxGeometry(0.09, 1.5, 1.04);
      g.translate(W / 2 - 0.04, 1.15, -0.1);
      return colorFaces(g, (out, p) => out.set(p.y > 1.2 ? '#e0a03a' : '#d8d2c4'));
    })(),
  ]);
  const glass = merge([
    box(W - 0.1, 1.9, 0.02, 0, 1.15, -D / 2 + 0.05, '#9fb6bf', 0),
    box(0.02, 1.9, D - 0.15, -W / 2, 1.15, 0, '#9fb6bf', 0),
  ]);
  // Origin at the back glass, so the shelter stands on the pavement in front of it.
  for (const g of [frame, ad, glass]) g.translate(0, 0, D / 2 - 0.05);
  return { name: 'busstop', parts: [{ geometry: frame, mat: 'trim' }, { geometry: ad, mat: 'stone' }, { geometry: glass, mat: 'glass' }] };
}

/** Traffic lights on a corner: a pole and a three-lamp head facing the road. */
function signal(): PropModel {
  const pole = merge([
    cyl(0.07, 0.09, 4.1, 0, 2.05, 0, '#3a3f44'),
    box(0.06, 0.06, 1.6, 0, 3.95, 0.8, '#3a3f44', 0.02),
    box(0.3, 0.86, 0.24, 0, 3.4, 1.55, '#1d2023', 0.02),
    box(0.28, 0.72, 0.22, 0, 2.2, 0.12, '#1d2023', 0.02),
  ]);
  const lamps = merge([
    ...[['#d23a2a', 3.66], ['#e0a02e', 3.4], ['#3dbb5c', 3.14]].map(([c, y]) => box(0.16, 0.16, 0.04, 0, y as number, 1.68, c as string, 0)),
    ...[['#d23a2a', 2.42], ['#e0a02e', 2.2], ['#3dbb5c', 1.98]].map(([c, y]) => box(0.14, 0.14, 0.04, 0, y as number, 0.24, c as string, 0)),
  ]);
  return { name: 'signal', parts: [{ geometry: pole, mat: 'trim' }, { geometry: lamps, mat: 'stone' }] };
}

export type StreetKind = 'lamp' | 'planter' | 'bench' | 'bin' | 'hydrant' | 'busstop' | 'signal';
let STREET: Record<StreetKind, PropModel> | null = null;
/** Every street-furniture model, built once per session. */
export function getStreetProps(): Record<StreetKind, PropModel> {
  return (STREET ??= { lamp: lamp(), planter: planter(), bench: bench(), bin: bin(), hydrant: hydrant(), busstop: busStop(), signal: signal() });
}
