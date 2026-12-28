'use client';
/**
 * Draws a port laid out by fps/port.ts: the concrete apron and its markings, the
 * quay wall and fenders, the sea beyond, the stacked containers, the steel stairs,
 * the gantry cranes, light towers, forklifts, the gatehouse, pallets, bollards and
 * the ship alongside. The warehouses and office are <House>s; every collider is
 * already in the mission's cover.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { PortLayout } from '../fps/port';
import { CONTAINER } from '../fps/port';
import type { CoverBox } from '../fps/FpsSim';
import { PropSet, type PropPlacement } from './props/PropSet';
import { box, merge, solid, getPropMaterials, type Geo } from './props/kit';
import { CONTAINER_PAINT, getPortProps } from './props/port';

/** Concrete slabs, 6 m square, with joints and the odd stain (one tile = one slab). */
function slabTexture(): THREE.Texture {
  const S = 256, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#a19d94';
  g.fillRect(0, 0, S, S);
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 900; k++) {
    const v = 140 + rnd() * 40;
    g.fillStyle = `rgba(${v},${v - 3},${v - 9},${0.12 + rnd() * 0.15})`;
    g.fillRect(rnd() * S, rnd() * S, 2 + rnd() * 10, 2 + rnd() * 10);
  }
  for (let k = 0; k < 6; k++) {
    const grad = g.createRadialGradient(rnd() * S, rnd() * S, 2, rnd() * S, rnd() * S, 30 + rnd() * 40);
    grad.addColorStop(0, 'rgba(70,64,56,.18)'); grad.addColorStop(1, 'rgba(70,64,56,0)');
    g.fillStyle = grad; g.fillRect(0, 0, S, S);
  }
  g.fillStyle = '#6f6b64';
  g.fillRect(0, 0, S, 3); g.fillRect(0, 0, 3, S);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Ripples for the water: a tiling normal map from soft noise blobs. */
function rippleNormals(): THREE.Texture {
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const img = g.createImageData(S, S);
  const h = (x: number, y: number) => Math.sin(x * 0.29) * Math.cos(y * 0.23) + 0.6 * Math.sin((x + y) * 0.47 + 1.3) + 0.35 * Math.cos((x - y) * 0.71);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const sx = (2 * Math.PI) / S;
    const dx = h((x + 1) * sx * 20, y * sx * 20) - h((x - 1) * sx * 20, y * sx * 20);
    const dy = h(x * sx * 20, (y + 1) * sx * 20) - h(x * sx * 20, (y - 1) * sx * 20);
    const i = (y * S + x) * 4;
    img.data[i] = 128 + dx * 40; img.data[i + 1] = 128 + dy * 40; img.data[i + 2] = 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(60, 60);
  return t;
}

const WATER_Y = -1.15;
const m4 = (x: number, y: number, z: number, yaw: number, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(sx, sy, sz));
const hash = (x: number, z: number, s = 0) => { const h = Math.sin(x * 12.9898 + z * 78.233 + s * 37.7) * 43758.5453; return h - Math.floor(h); };

/** The steel stairs, one box per step (as solid as their colliders) with a nosing
 *  stripe, and a stepped handrail on the open side. */
function stairGeometry(steps: readonly CoverBox[], stacks: PortLayout['stacks']): Geo {
  const parts: Geo[] = [];
  for (const s of steps) {
    const y0 = s.y0 ?? 0;
    parts.push(box(s.w, s.h - y0, s.d, s.x, (y0 + s.h) / 2, s.z, '#59626b', 0.05));
    parts.push(box(s.w + 0.01, 0.025, s.d * 0.3, s.x, s.h + 0.005, s.z, '#d0a03a', 0));
    // The rail goes on the side away from the containers.
    const near = stacks.find((k) => Math.abs(k.z - s.z) < CONTAINER.w && Math.abs(k.x - s.x) < CONTAINER.l / 2 + 2);
    const side = near ? Math.sign(s.x - near.x) : 1;
    const rx = s.x + side * (s.w / 2 - 0.03);
    parts.push(box(0.04, 1.0, 0.04, rx, s.h + 0.5, s.z, '#3a3f44', 0));
    parts.push(box(0.05, 0.05, s.d + 0.02, rx, s.h + 1.0, s.z, '#3a3f44', 0));
  }
  return merge(parts);
}

/** The ship: a long hull (bow to −z), a white bridge house aft, a funnel. */
function shipGeometry(len: number, beam: number): Geo {
  const hw = beam / 2, hl = len / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, hl); shape.lineTo(hw, hl); shape.lineTo(hw, -hl + 16);
  shape.quadraticCurveTo(hw * 0.6, -hl + 2, 0, -hl); shape.quadraticCurveTo(-hw * 0.6, -hl + 2, -hw, -hl + 16); shape.closePath();
  // The hull in bands, each its own extrusion so the colours stay crisp: red
  // underbody (below the waterline), the dark topsides, a white sheer line, the deck.
  const parts: Geo[] = [];
  const band = (top: number, depth: number, hex: string) => {
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
    g.rotateX(Math.PI / 2);      // extrudes downward from y 0
    g.translate(0, top, 0);
    parts.push(solid(g, hex, 0.02));
  };
  band(-1.0, 4, '#7d2a22');
  band(6.2, 7.2, '#1f2d3d');
  band(7.0, 0.8, '#d8d4c8');
  parts.push(box(beam - 1.5, 0.1, len - 20, 0, 7.02, 6, '#5b4b3f', 0.04));   // the deck
  // The bridge house aft, windows in bands; the funnel behind it.
  const bz = hl - 9;
  parts.push(box(beam - 2, 13, 9, 0, 7 + 6.5, bz, '#ecebe6', 0.02));
  for (let k = 0; k < 4; k++) parts.push(box(beam - 1.9, 0.7, 9.05, 0, 9 + k * 3, bz, '#2b3a46', 0));
  parts.push(box(beam + 2, 0.4, 3, 0, 7 + 12.6, bz - 4.5, '#ecebe6', 0.02));   // bridge wings
  parts.push(box(4, 6, 4, 0, 7 + 16, bz + 2.5, '#2c4f7c', 0.02));
  parts.push(box(4.05, 0.8, 4.05, 0, 7 + 18.5, bz + 2.5, '#1a1a1a', 0));
  return merge(parts);
}

export function PortScenery({ port, viewPos, lightFx }: { port: PortLayout; viewPos: () => { x: number; z: number }; lightFx?: boolean }) {
  const kit = useMemo(() => getPortProps(), []);
  const ripple = useRef<THREE.Texture | null>(null);
  const mats = useMemo(() => {
    const normalMap = rippleNormals();
    ripple.current = normalMap;
    return {
      apron: new THREE.MeshLambertMaterial({ map: slabTexture() }),
      flat: getPropMaterials().stone,
      water: new THREE.MeshStandardMaterial({ color: '#2a5566', roughness: 0.22, metalness: 0.15, normalMap, normalScale: new THREE.Vector2(0.5, 0.5) }),
    };
  }, []);
  useFrame((_, dt) => { if (ripple.current) { ripple.current.offset.x += dt * 0.004; ripple.current.offset.y += dt * 0.0025; } });

  const geo = useMemo(() => {
    const a = port.apron, w = a.maxX - a.minX, d = a.maxZ - a.minZ;
    const apron = new THREE.PlaneGeometry(w, d, 1, 1);
    apron.rotateX(-Math.PI / 2);
    apron.translate((a.minX + a.maxX) / 2, 0.012, (a.minZ + a.maxZ) / 2);
    const uv = apron.attributes.uv as THREE.BufferAttribute, pos = apron.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 6, pos.getZ(i) / 6);

    const flat: Geo[] = [];
    const q = port.quayX;
    // Quay wall down into the water, with black rubber fenders.
    flat.push(box(1.4, 4.2, d, q - 0.7, -2.12, (a.minZ + a.maxZ) / 2, '#8f8b82', 0.03));
    for (let z = a.minZ + 4; z < a.maxZ - 2; z += 8) flat.push(box(0.4, 1.4, 1.0, q + 0.2, -0.9, z, '#1c1c1c', 0.02));
    // Markings: yellow safety line along the quay, the crane rails, the lane edges.
    flat.push(box(0.2, 0.01, d, q - 3, 0.02, (a.minZ + a.maxZ) / 2, '#d9b02c', 0));
    for (const rx of [q - 8, q - 1.5]) flat.push(box(0.35, 0.02, d, rx, 0.022, (a.minZ + a.maxZ) / 2, '#4a4d50', 0.02));
    const L = port.lane;
    for (const z of [L.minZ, L.maxZ]) for (let x = L.minX + 6; x < q - 10; x += 4) flat.push(box(2.2, 0.01, 0.14, x, 0.02, z, '#e9e6dc', 0));
    // Yellow hatching where the trucks turn in at the gate.
    for (let i = 0; i < 6; i++) flat.push(box(0.3, 0.01, 7, L.minX + 1.5 + i * 0.8, 0.02, (L.minZ + L.maxZ) / 2, '#d9b02c', 0));
    // Bollards are drawn from their colliders below; the sea is its own mesh.
    return { apron, flat: merge(flat), stairs: stairGeometry(port.steps, port.stacks), ship: shipGeometry(port.ship.length, port.ship.beam) };
  }, [port]);

  const placed = useMemo(() => {
    const containers: PropPlacement[] = [];
    const paint = CONTAINER_PAINT.map((c) => new THREE.Color(c));
    for (const s of port.stacks) s.paint.forEach((p, k) => {
      const flip = hash(s.x, s.z, k) < 0.5 ? 0 : Math.PI;
      containers.push({ variant: 0, matrix: m4(s.x, k * CONTAINER.h, s.z, flip + (hash(s.x, s.z, k + 9) - 0.5) * 0.02), color: paint[p] });
    });
    // Containers stacked on the ship's deck, long side fore and aft.
    const sh = port.ship, deckY = 7;
    for (let bz = -sh.length / 2 + 20; bz < sh.length / 2 - 18; bz += CONTAINER.l + 0.5) {
      for (let row = 0; row < 7; row++) {
        const tiers = 1 + Math.floor(hash(bz, row, 1) * 4);
        for (let t = 0; t < tiers; t++) {
          containers.push({
            variant: 0, matrix: m4(sh.x - 7.3 + row * 2.44, deckY + t * CONTAINER.h, sh.z + bz, Math.PI / 2),
            color: paint[Math.floor(hash(bz, row, t + 3) * paint.length)],
          });
        }
      }
    }
    const by = { crane: [] as PropPlacement[], lighttower: [] as PropPlacement[], forklift: [] as PropPlacement[], booth: [] as PropPlacement[], boom: [] as PropPlacement[], pallets: [] as PropPlacement[], bollard: [] as PropPlacement[] };
    for (const p of port.props) {
      const yaw = (p.rot * Math.PI) / 2;
      if (p.kind === 'stair') continue;
      if (p.kind === 'pallets') by.pallets.push({ variant: 0, matrix: m4(p.x, 0, p.z, 0, p.w, p.h, p.d) });
      else if (p.kind === 'crane') by.crane.push({ variant: 0, matrix: m4(p.x, 0, p.z, 0), color: new THREE.Color('#c8552b') });
      else by[p.kind].push({ variant: 0, matrix: m4(p.x, 0, p.z, yaw) });
    }
    for (const c of port.cover) if (c.kind === 'bollard') by.bollard.push({ variant: 0, matrix: m4(c.x, 0, c.z, 0) });
    return { containers, ...by };
  }, [port]);

  const far = useMemo(() => ({ viewPos, radius: 260, cell: 16 }), [viewPos]);
  const yard = useMemo(() => ({ viewPos, radius: 150, cell: 10 }), [viewPos]);
  const near = useMemo(() => ({ viewPos, radius: 70, cell: 6 }), [viewPos]);
  const q = port.quayX;

  return (
    <group>
      <mesh geometry={geo.apron} material={mats.apron} receiveShadow />
      <mesh geometry={geo.flat} material={mats.flat} receiveShadow />
      <mesh geometry={geo.stairs} material={mats.flat} castShadow receiveShadow />
      <mesh geometry={geo.ship} material={mats.flat} position={[port.ship.x, 0, port.ship.z]} />
      <mesh position={[q + 700, WATER_Y, (port.area.minZ + port.area.maxZ) / 2]} rotation={[-Math.PI / 2, 0, 0]} material={mats.water}>
        <planeGeometry args={[1400, 1800]} />
      </mesh>
      {/* Phones get the plain box: hundreds of ribbed containers is too many triangles. */}
      <PropSet variants={[lightFx ? kit.containerLow : kit.container]} placements={placed.containers} cull={yard} />
      <PropSet variants={[kit.crane]} placements={placed.crane} cull={far} />
      <PropSet variants={[kit.lighttower]} placements={placed.lighttower} cull={far} />
      <PropSet variants={[kit.forklift]} placements={placed.forklift} cull={near} />
      <PropSet variants={[kit.booth]} placements={placed.booth} cull={near} />
      <PropSet variants={[kit.boom]} placements={placed.boom} cull={near} />
      <PropSet variants={[kit.pallets]} placements={placed.pallets} cull={near} />
      <PropSet variants={[kit.bollard]} placements={placed.bollard} cull={near} castShadow={false} />
    </group>
  );
}
