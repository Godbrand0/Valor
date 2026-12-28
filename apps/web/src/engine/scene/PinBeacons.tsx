'use client';
/**
 * Map pins standing in the world: a tall beam of light you can see from anywhere
 * (no fog on it), a ring on the ground, and the pin's number and distance floating
 * over it. Reads the pins from the map's MapBus each frame (ui/Minimap), so
 * dropping a pin on the map puts its beam up straight away.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { MAX_PINS, type MapBus } from '../ui/Minimap';

export function PinBeacons({ bus }: { bus: React.MutableRefObject<MapBus> }) {
  const groups = useRef<(THREE.Group | null)[]>([]);
  const labels = useRef<(HTMLDivElement | null)[]>([]);
  const mats = useMemo(() => ({
    // Normal blending, not additive: an additive beam vanishes against a bright sky.
    beam: new THREE.MeshBasicMaterial({ color: '#ffbf2e', transparent: true, opacity: 0.3, depthWrite: false, fog: false, side: THREE.DoubleSide }),
    core: new THREE.MeshBasicMaterial({ color: '#ffd24a', transparent: true, opacity: 0.85, depthWrite: false, fog: false }),
    ring: new THREE.MeshBasicMaterial({ color: '#ffd35c', transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide }),
  }), []);
  useFrame(({ clock }) => {
    const B = bus.current;
    for (let i = 0; i < MAX_PINS; i++) {
      const g = groups.current[i], p = B.pins[i];
      if (!g) continue;
      g.visible = !!p;
      if (!p) continue;
      g.position.set(p.x, 0, p.z);
      const ring = g.children[2];
      const k = 1 + 0.15 * Math.sin(clock.elapsedTime * 3 + i);
      ring.scale.set(k, k, 1);
      const el = labels.current[i];
      if (el) el.textContent = `${i + 1} · ${Math.round(Math.hypot(p.x - B.x, p.z - B.z))} m`;
    }
  });
  return (
    <group>
      {Array.from({ length: MAX_PINS }, (_, i) => (
        <group key={i} ref={(g) => { groups.current[i] = g; }} visible={false}>
          <mesh position={[0, 40, 0]} material={mats.beam} renderOrder={10}><cylinderGeometry args={[0.7, 0.7, 80, 10, 1, true]} /></mesh>
          <mesh position={[0, 40, 0]} material={mats.core} renderOrder={11}><cylinderGeometry args={[0.18, 0.18, 80, 6, 1, true]} /></mesh>
          <mesh position={[0, 0.06, 0]} rotation={[-Math.PI / 2, 0, 0]} material={mats.ring}><ringGeometry args={[0.9, 1.15, 28]} /></mesh>
          <Html position={[0, 3.2, 0]} center zIndexRange={[18, 0]} style={{ pointerEvents: 'none' }}>
            <div ref={(el) => { labels.current[i] = el; }}
              style={{ whiteSpace: 'nowrap', padding: '2px 7px', borderRadius: 6, background: 'rgba(20,14,2,.72)', border: '1px solid #f5c542', color: '#ffe08a', fontSize: 11, fontWeight: 800, letterSpacing: 0.5, fontFamily: 'system-ui, sans-serif' }} />
          </Html>
        </group>
      ))}
    </group>
  );
}
