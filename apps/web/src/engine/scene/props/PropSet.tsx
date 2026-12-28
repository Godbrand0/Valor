'use client';
/**
 * Draw any number of props from a set of variants: one InstancedMesh per variant
 * part, whatever the count. This is the one way scenery props reach the screen.
 *
 * Placements are plain data (variant index + matrix + optional colour), so a map of
 * any size just hands over a longer list. With `cull`, only the props within `radius`
 * of the viewer are uploaded, re-chosen whenever the viewer crosses into a new `cell`:
 * a map ten times bigger draws about the same number of triangles.
 */
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { getPropMaterials, type PropModel, type PropMat } from './kit';

export interface PropPlacement {
  variant: number;
  matrix: THREE.Matrix4;
  /** Instance colour: paints a car's 'paint' part; tints foliage and stone. Never
   *  applied to 'trim' or 'glass'. */
  color?: THREE.Color;
}

export interface PropCull {
  viewPos: () => { x: number; z: number };
  /** Props further than this (metres, on the ground plane) aren't drawn. */
  radius: number;
  /** Re-pick the visible set when the viewer moves into a new cell this size. */
  cell?: number;
}

const WHITE = new THREE.Color(1, 1, 1);
const TINTED: Record<PropMat, boolean> = { foliage: true, stone: true, paint: true, trim: false, glass: false };

export function PropSet({ variants, placements, cull, castShadow = true, receiveShadow = true }: {
  variants: PropModel[];
  placements: readonly PropPlacement[];
  cull?: PropCull;
  castShadow?: boolean;
  receiveShadow?: boolean;
}) {
  const mats = getPropMaterials();
  const byVariant = useMemo(() => {
    const out: { p: PropPlacement; x: number; z: number }[][] = variants.map(() => []);
    for (const p of placements) {
      if (p.variant < 0 || p.variant >= variants.length) continue;
      out[p.variant].push({ p, x: p.matrix.elements[12], z: p.matrix.elements[14] });
    }
    return out;
  }, [variants, placements]);

  const hasColor = useMemo(() => byVariant.map((l) => l.some((it) => it.p.color)), [byVariant]);
  const meshes = useRef<(THREE.InstancedMesh | null)[][]>([]);
  const shown = useRef<string | null>(null);

  const upload = (cx: number | null, cz: number | null) => {
    const r2 = cull ? cull.radius * cull.radius : Infinity;
    byVariant.forEach((list, vi) => {
      const parts = meshes.current[vi];
      if (!parts) return;
      let n = 0;
      for (const it of list) {
        if (cx !== null && cz !== null && (it.x - cx) ** 2 + (it.z - cz) ** 2 > r2) continue;
        parts.forEach((m, pi) => {
          if (!m) return;
          m.setMatrixAt(n, it.p.matrix);
          if (TINTED[variants[vi].parts[pi].mat] && hasColor[vi]) m.setColorAt(n, it.p.color ?? WHITE);
        });
        n++;
      }
      for (const m of parts) {
        if (!m) continue;
        m.count = n;
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
        m.computeBoundingSphere();
      }
    });
  };
  // Lay everything out before the first frame is drawn (never a heap at the origin).
  useLayoutEffect(() => {
    shown.current = null;
    if (!cull) upload(null, null);
    else {
      const v = cull.viewPos();
      upload(v.x, v.z);
      const cell = cull.cell ?? 8;
      shown.current = `${Math.floor(v.x / cell)},${Math.floor(v.z / cell)}`;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byVariant, hasColor]);

  useFrame(() => {
    if (!cull) return;
    const v = cull.viewPos();
    const cell = cull.cell ?? 8;
    const key = `${Math.floor(v.x / cell)},${Math.floor(v.z / cell)}`;
    if (key === shown.current) return;
    shown.current = key;
    upload(v.x, v.z);
  });

  return (
    <group>
      {variants.map((model, vi) => {
        const count = byVariant[vi].length;
        if (!count) return null;
        return model.parts.map((part, pi) => (
          <instancedMesh
            key={`${model.name}:${pi}:${count}`}
            ref={(m) => { (meshes.current[vi] ??= [])[pi] = m; }}
            args={[part.geometry, mats[part.mat], count]}
            castShadow={castShadow}
            receiveShadow={receiveShadow}
          />
        ));
      })}
    </group>
  );
}
