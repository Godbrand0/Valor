'use client';

import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { GRENADE, predictThrow } from '../fps/grenade';
import type { CoverBox, Vec3 } from '../fps/FpsSim';

/** Most points an arc can have (FUSE at the 1/30 s preview step, plus the start). */
const MAX_POINTS = Math.ceil(GRENADE.FUSE * 30) + 2;
const COLOR = '#ffb347';

export interface GrenadeAimGuideApi {
  /** Show the arc for a throw from `eye` along `dir` (unit) and ring where it goes off. */
  show(eye: Vec3, dir: Vec3, cover: readonly CoverBox[]): void;
  hide(): void;
}

/**
 * The hold-to-throw guide: the grenade's flight as a line, and the blast radius as
 * a ring on the ground where it will go off. Driven imperatively from the frame
 * loop (no React state per frame); the path comes from `predictThrow`, the same
 * flight the sim runs, so the ring is where the bang really lands.
 *
 * Drawn over the world (no depth test) so the line stays readable through the
 * floor clutter and over a wall you're lobbing past.
 */
export const GrenadeAimGuide = forwardRef<GrenadeAimGuideApi>(function GrenadeAimGuide(_, ref) {
  const group = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Group>(null);

  const line = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 3), 3));
    geo.setDrawRange(0, 0);
    const mat = new THREE.LineDashedMaterial({ color: COLOR, dashSize: 0.35, gapSize: 0.18, transparent: true, opacity: 0.95, depthTest: false, toneMapped: false });
    const l = new THREE.Line(geo, mat);
    l.frustumCulled = false;
    l.renderOrder = 998;
    return l;
  }, []);

  useImperativeHandle(ref, () => ({
    show(eye, dir, cover) {
      const g = group.current, r = ring.current;
      if (!g || !r) return;
      const { points, end } = predictThrow(eye, dir, cover);
      const pos = line.geometry.getAttribute('position') as THREE.BufferAttribute;
      const n = Math.min(points.length, MAX_POINTS);
      for (let i = 0; i < n; i++) pos.setXYZ(i, points[i][0], points[i][1], points[i][2]);
      pos.needsUpdate = true;
      line.geometry.setDrawRange(0, n);
      line.geometry.computeBoundingSphere();
      line.computeLineDistances();
      // The ring sits on whatever it came to rest on (floor or a crate top).
      r.position.set(end[0], Math.max(0, end[1] - GRENADE.R) + 0.04, end[2]);
      g.visible = true;
    },
    hide() {
      if (group.current) group.current.visible = false;
    },
  }), [line]);

  return (
    <group ref={group} visible={false}>
      <primitive object={line} />
      <group ref={ring}>
        {/* blast reach */}
        <mesh rotation-x={-Math.PI / 2} renderOrder={997}>
          <ringGeometry args={[GRENADE.RADIUS - 0.12, GRENADE.RADIUS, 64]} />
          <meshBasicMaterial color={COLOR} transparent opacity={0.75} depthTest={false} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
        {/* the deadly middle, filled faintly */}
        <mesh rotation-x={-Math.PI / 2} renderOrder={996}>
          <circleGeometry args={[GRENADE.RADIUS * 0.3, 40]} />
          <meshBasicMaterial color="#ff6a3c" transparent opacity={0.28} depthTest={false} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
        <mesh rotation-x={-Math.PI / 2} renderOrder={997}>
          <circleGeometry args={[0.18, 20]} />
          <meshBasicMaterial color={COLOR} transparent opacity={0.95} depthTest={false} depthWrite={false} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
});
