'use client';

/**
 * The land around the fight: hills, tree lines, houses and floor grass (layout in
 * ./outskirtsLayout). Scenery only — nothing here is a collider.
 *
 * Draw-call budget is the point of the structure: every tree of a kind across all
 * live tiles is ONE InstancedMesh, so are the houses, their windows and the grass.
 * The terrain is one mesh per tile. ~10 draws for the lot.
 *
 * Endless: the four live tiles leapfrog along Z with the viewer (`viewZ`), and
 * the instance matrices are rewritten only when the tile window actually shifts.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  TILE, halfWOf, cXOf, hillHeight, treesForTile, housesForTile, grassForTile, tilesAround,
  COMPOUND_HALF_D, type OutskirtsStyle, type OutskirtsOpts, type TreeSpec,
} from './outskirtsLayout';

interface Palette {
  low: string; mid: string; high: string;         // terrain: valley → slope → crest
  leaf: string; pine: string; bark: string; dead: string;
  wall: string; roof: string; trim: string;
  window: string; windowGlow: number;               // emissive strength (lit at night)
  grass: string; grassTip: string;
}

const PALETTES: Record<OutskirtsStyle, Palette> = {
  // Daylight, a burned farming village: dry grass, olive scrub, sun-bleached plaster.
  ashfall: {
    low: '#8f8466', mid: '#7d8150', high: '#5f6b3c',
    leaf: '#5d7a35', pine: '#3f5a2e', bark: '#4a3a2a', dead: '#3b3029',
    wall: '#c9b99a', roof: '#8c3f2c', trim: '#5a4634',
    window: '#2a3440', windowGlow: 0,
    grass: '#7f8a3c', grassTip: '#c2b866',
  },
  // Golden hour: warm slopes, dark pine belts, windows starting to glow.
  proving: {
    low: '#8a7356', mid: '#6f6a40', high: '#4c5530',
    leaf: '#6b7a34', pine: '#2f4a2c', bark: '#3f3024', dead: '#3a2e26',
    wall: '#c7a982', roof: '#6e3426', trim: '#4a3828',
    window: '#ffb35c', windowGlow: 0.9,
    grass: '#8c8a3a', grassTip: '#d9b25e',
  },
  // Night: blue-black hills, silhouetted pines, lit windows as the only warmth.
  rift: {
    low: '#2c3346', mid: '#232c3c', high: '#1a2230',
    leaf: '#22352e', pine: '#18282a', bark: '#1d1a1c', dead: '#222026',
    wall: '#4c5160', roof: '#2a2630', trim: '#1e1c24',
    window: '#ffc070', windowGlow: 1.6,
    grass: '#2e4a3e', grassTip: '#4f7a62',
  },
  // Open country on a clear morning: the valley matches the field's grass so the
  // ground runs on past the fence into the hills without a seam.
  field: {
    low: '#6f8a3e', mid: '#5f7c36', high: '#48652d',
    leaf: '#4f7a2e', pine: '#2f5230', bark: '#4a3826', dead: '#4a3c30',
    wall: '#c9b99a', roof: '#8c3f2c', trim: '#5a4634',
    window: '#2a3440', windowGlow: 0,
    grass: '#6f8a3a', grassTip: '#b8c46a',
  },
  // The red kill-house: scorched, dead country.
  survival: {
    low: '#4a3036', mid: '#3c262c', high: '#2c1c22',
    leaf: '#3a2a26', pine: '#2c2422', bark: '#24191a', dead: '#2a1d1e',
    wall: '#6a5458', roof: '#3a2226', trim: '#2a1c1e',
    window: '#ff6a52', windowGlow: 1.2,
    grass: '#4a3a30', grassTip: '#6a5040',
  },
};

/** One terrain tile: a segmented plane with heights and vertex colours baked in. */
function terrainGeometry(z0: number, opts: OutskirtsOpts, pal: Palette): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(halfWOf(opts) * 2, TILE, opts.sea ? 112 : 56, 16);
  g.rotateX(-Math.PI / 2);
  g.translate(cXOf(opts), 0, 0);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const low = new THREE.Color(pal.low), mid = new THREE.Color(pal.mid), high = new THREE.Color(pal.high);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i) + z0 + TILE / 2;
    const h = hillHeight(x, z, opts);
    pos.setY(i, h);
    // Valley floor → grassy slope → darker crest, with a little noise so slopes
    // don't band.
    const t = Math.min(1, Math.max(0, h / 9 + Math.sin(x * 0.7 + z * 0.43) * 0.06));
    if (h < -0.5) c.set('#6d6a58');                 // seabed: sand under the water
    else if (t < 0.4) c.copy(low).lerp(mid, t / 0.4); else c.copy(mid).lerp(high, (t - 0.4) / 0.6);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

/** A gabled house: walls, a pitched roof, a door and a chimney, coloured by vertex. */
function houseGeometry(pal: Palette): THREE.BufferGeometry {
  const paint = (geo: THREE.BufferGeometry, hex: string) => {
    const col = new THREE.Color(hex);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return geo.index ? geo.toNonIndexed() : geo;
  };
  // Unit house 1 × 1 footprint (scaled per instance); walls 0.6 tall, roof above.
  const walls = new THREE.BoxGeometry(1, 0.6, 1); walls.translate(0, 0.3, 0);
  const tri = new THREE.Shape();
  tri.moveTo(-0.56, 0); tri.lineTo(0.56, 0); tri.lineTo(0, 0.36); tri.lineTo(-0.56, 0);
  const roof = new THREE.ExtrudeGeometry(tri, { depth: 1.1, bevelEnabled: false });
  roof.translate(0, 0.6, -0.55);
  const door = new THREE.BoxGeometry(0.16, 0.3, 0.02); door.translate(0, 0.15, 0.505);
  const chimney = new THREE.BoxGeometry(0.1, 0.3, 0.1); chimney.translate(0.24, 0.82, -0.2);
  const merged = mergeGeometries([
    paint(walls, pal.wall), paint(roof, pal.roof), paint(door, pal.trim), paint(chimney, pal.trim),
  ].map((g) => { g.deleteAttribute('uv'); return g; }));
  merged.computeVertexNormals();
  return merged;
}

/** Four windows on the front and one per side, matching houseGeometry's unit box. */
function windowGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (x: number, y: number, z: number, ry: number) => {
    const p = new THREE.PlaneGeometry(0.14, 0.12); p.rotateY(ry); p.translate(x, y, z); parts.push(p);
  };
  add(-0.3, 0.38, 0.506, 0); add(0.3, 0.38, 0.506, 0);
  add(0.506, 0.38, 0, Math.PI / 2); add(-0.506, 0.38, 0, -Math.PI / 2);
  add(0, 0.38, -0.506, Math.PI);
  return mergeGeometries(parts);
}

/** A tuft: three thin blades fanned around the root, tip colour by vertex height. */
function tuftGeometry(pal: Palette): THREE.BufferGeometry {
  const base = new THREE.Color(pal.grass), tip = new THREE.Color(pal.grassTip);
  const pos: number[] = [], col: number[] = [];
  for (let b = 0; b < 3; b++) {
    const a = (b / 3) * Math.PI + 0.3, lean = 0.06 * (b - 1);
    const cx = Math.cos(a) * 0.05, cz = Math.sin(a) * 0.05;
    const h = 0.26 + b * 0.05;
    pos.push(-cx, 0, -cz, cx, 0, cz, lean, h, lean * 0.5);
    col.push(base.r, base.g, base.b, base.r, base.g, base.b, tip.r, tip.g, tip.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

export function Outskirts({ style, endless, minimal, viewZ, field }: {
  style: OutskirtsStyle;
  /** Open-country op: hills start past the field's edge, no houses, no floor grass
   *  (FieldScenery grows its own). */
  field?: { inner: number; halfD: number; centerZ: number; halfW: number; centerX?: number; sea?: 'east' };
  endless: boolean;
  /** Lowest quality tier: no grass, half the trees. */
  minimal: boolean;
  /** Where the viewer is along Z (endless only; authored ops are fixed). */
  viewZ: () => number;
}) {
  const opts = useMemo<OutskirtsOpts>(
    () => (field ? { ends: true, inner: field.inner, halfD: field.halfD, centerZ: field.centerZ, halfW: field.halfW, centerX: field.centerX, sea: field.sea, houses: false } : { ends: !endless }),
    [endless, field?.inner, field?.halfD, field?.centerZ, field?.halfW, field?.centerX, field?.sea], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const pal = PALETTES[style];
  const treesPerTile = minimal ? 22 : 46;

  // Materials: lambert + vertex colours — cheap, fogged, lit by the zone's sun.
  const mats = useMemo(() => ({
    terrain: new THREE.MeshLambertMaterial({ vertexColors: true }),
    house: new THREE.MeshLambertMaterial({ vertexColors: true }),
    window: new THREE.MeshLambertMaterial({ color: pal.window, emissive: pal.window, emissiveIntensity: pal.windowGlow, side: THREE.DoubleSide }),
    trunk: new THREE.MeshLambertMaterial({ color: pal.bark }),
    dead: new THREE.MeshLambertMaterial({ color: pal.dead }),
    leaf: new THREE.MeshLambertMaterial({ color: pal.leaf, flatShading: true }),
    pine: new THREE.MeshLambertMaterial({ color: pal.pine, flatShading: true }),
    grass: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  }), [pal]);
  const geos = useMemo(() => ({
    trunk: new THREE.CylinderGeometry(0.12, 0.2, 1, 6).translate(0, 0.5, 0),
    deadTrunk: new THREE.CylinderGeometry(0.06, 0.18, 1, 5).translate(0, 0.5, 0),
    round: new THREE.IcosahedronGeometry(1, 0),
    pine: new THREE.ConeGeometry(1, 1, 7).translate(0, 0.5, 0),
    house: houseGeometry(pal),
    window: windowGeometry(),
    tuft: tuftGeometry(pal),
  }), [pal]);
  useEffect(() => () => {
    Object.values(mats).forEach((m) => m.dispose());
    Object.values(geos).forEach((g) => g.dispose());
  }, [mats, geos]);

  // Authored ops: four fixed tiles centred on the compound. Endless: four that move.
  // (An open map spans more: enough tiles to reach past its end hills both ways.)
  const fixedTiles = useMemo(() => {
    if (!field) return [-2, -1, 0, 1].map((k) => k * TILE);
    const lo = Math.floor((field.centerZ - field.halfD - 40) / TILE), hi = Math.ceil((field.centerZ + field.halfD + 40) / TILE);
    return Array.from({ length: hi - lo }, (_, i) => (lo + i) * TILE);
  }, [field?.centerZ, field?.halfD]); // eslint-disable-line react-hooks/exhaustive-deps
  const tileRefs = useRef<Array<THREE.Mesh | null>>([]);
  const terrainGeos = useRef<Map<number, THREE.BufferGeometry>>(new Map());
  const geoFor = (z0: number) => {
    // Endless tiles are identical (periodic terrain), so one geometry serves all.
    const key = endless ? 0 : z0;
    let g = terrainGeos.current.get(key);
    if (!g) { g = terrainGeometry(endless ? 0 : z0, opts, pal); terrainGeos.current.set(key, g); }
    return g;
  };
  useEffect(() => () => { terrainGeos.current.forEach((g) => g.dispose()); terrainGeos.current.clear(); }, [opts, pal]);

  const MAX_TILES = Math.max(4, fixedTiles.length);
  const trunkRef = useRef<THREE.InstancedMesh>(null);
  const deadRef = useRef<THREE.InstancedMesh>(null);
  const roundRef = useRef<THREE.InstancedMesh>(null);
  const pineRef = useRef<THREE.InstancedMesh>(null);
  const houseRef = useRef<THREE.InstancedMesh>(null);
  const windowRef = useRef<THREE.InstancedMesh>(null);
  const grassRef = useRef<THREE.InstancedMesh>(null);
  const grassPerTile = minimal || field ? 0 : 560;
  const shownBase = useRef<number | null>(null);

  /** Rewrite every instance for the tiles starting at `tiles`. */
  const layout = (tiles: number[]) => {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    let nt = 0, nd = 0, nr = 0, np = 0, nh = 0, ng = 0;
    const put = (mesh: THREE.InstancedMesh | null, i: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, rot: number) => {
      if (!mesh) return;
      q.setFromAxisAngle(up, rot); p.set(x, y, z); s.set(sx, sy, sz);
      mesh.setMatrixAt(i, m.compose(p, q, s));
    };
    for (const z0 of tiles) {
      // In endless the layout is the same every tile; shift it to this tile.
      const trees: TreeSpec[] = treesForTile(endless ? 0 : z0, style, opts, treesPerTile)
        .map((t) => (endless ? { ...t, z: t.z + z0 } : t));
      for (const t of trees) {
        const k = t.scale;
        if (t.kind === 'dead') {
          put(deadRef.current, nd++, t.x, t.y, t.z, k * 1.1, k * 4.2, k * 1.1, t.rot);
        } else if (t.kind === 'round') {
          put(trunkRef.current, nt++, t.x, t.y, t.z, k, k * 2.4, k, t.rot);
          put(roundRef.current, nr++, t.x, t.y + k * 3.1, t.z, k * 1.7, k * 1.5, k * 1.7, t.rot);
        } else {
          put(trunkRef.current, nt++, t.x, t.y, t.z, k * 0.8, k * 1.6, k * 0.8, t.rot);
          put(pineRef.current, np++, t.x, t.y + k * 1.1, t.z, k * 1.6, k * 5.2, k * 1.6, t.rot);
        }
      }
      const houses = housesForTile(endless ? 0 : z0, opts).map((h) => (endless ? { ...h, z: h.z + z0 } : h));
      for (const h of houses) {
        // Unit house scaled: footprint w × d, walls 2.8 m (0.6 × 4.6).
        put(houseRef.current, nh, h.x, h.y, h.z, h.w, 4.6, h.d, h.rot);
        put(windowRef.current, nh++, h.x, h.y, h.z, h.w, 4.6, h.d, h.rot);
      }
      if (grassPerTile > 0) {
        for (const g of grassForTile(endless ? 0 : z0, grassPerTile)) {
          const z = endless ? g.z + z0 : g.z;
          if (!endless && Math.abs(z) > COMPOUND_HALF_D - 1) continue; // authored: on the compound floor only
          put(grassRef.current, ng++, g.x, 0, z, g.scale, g.scale, g.scale, g.rot);
        }
      }
    }
    const fin = (mesh: THREE.InstancedMesh | null, n: number) => {
      if (!mesh) return;
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    };
    fin(trunkRef.current, nt); fin(deadRef.current, nd); fin(roundRef.current, nr); fin(pineRef.current, np);
    fin(houseRef.current, nh); fin(windowRef.current, nh); fin(grassRef.current, ng);
  };

  // Authored: lay out once. Endless: whenever the viewer crosses into a new tile.
  // A layout effect, so no frame is ever drawn with every instance still sitting
  // at its default identity matrix (a heap of trees at the origin).
  useLayoutEffect(() => {
    shownBase.current = null;
    for (const r of [trunkRef, deadRef, roundRef, pineRef, houseRef, windowRef, grassRef]) if (r.current) r.current.count = 0;
    if (!endless) layout(fixedTiles);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endless, style, minimal]);

  useFrame(() => {
    if (!endless) return;
    const tiles = tilesAround(viewZ());
    if (shownBase.current === tiles[0]) return;
    shownBase.current = tiles[0];
    tiles.forEach((z0, i) => {
      const mesh = tileRefs.current[i];
      if (!mesh) return;
      mesh.geometry = geoFor(z0);
      mesh.position.z = z0 + TILE / 2;
    });
    layout(tiles);
  });

  const cap = MAX_TILES * treesPerTile;
  const houseCap = MAX_TILES * 4;
  const grassCap = Math.max(1, MAX_TILES * grassPerTile);
  return (
    <group>
      {(endless ? [0, 1, 2, 3] : fixedTiles).map((z0, i) => (
        <mesh
          key={i}
          ref={(m) => { tileRefs.current[i] = m; }}
          geometry={endless ? geoFor(0) : geoFor(z0)}
          material={mats.terrain}
          position={[0, 0, endless ? 0 : z0 + TILE / 2]}
          receiveShadow={false}
        />
      ))}
      <instancedMesh ref={trunkRef} args={[geos.trunk, mats.trunk, cap]} frustumCulled={false} />
      <instancedMesh ref={deadRef} args={[geos.deadTrunk, mats.dead, cap]} frustumCulled={false} />
      <instancedMesh ref={roundRef} args={[geos.round, mats.leaf, cap]} frustumCulled={false} />
      <instancedMesh ref={pineRef} args={[geos.pine, mats.pine, cap]} frustumCulled={false} />
      <instancedMesh ref={houseRef} args={[geos.house, mats.house, houseCap]} frustumCulled={false} />
      <instancedMesh ref={windowRef} args={[geos.window, mats.window, houseCap]} frustumCulled={false} />
      {grassPerTile > 0 && <instancedMesh ref={grassRef} args={[geos.tuft, mats.grass, grassCap]} frustumCulled={false} />}
    </group>
  );
}
