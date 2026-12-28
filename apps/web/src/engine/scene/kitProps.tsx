'use client';

import { forwardRef } from 'react';
import * as THREE from 'three';
import type { ThreeElements } from '@react-three/fiber';

/**
 * @module scene/kitProps
 * @description The 3D armor plate and frag grenade, as reusable pieces.
 *
 * One geometry and one material per part, shared by every copy at module level:
 * a pool of a dozen floor drops plus the grenades in flight used to build its
 * own geometry and material per slot (dozens of GPU buffers and material objects
 * for two shapes). Shared, it is a handful, and any scene that shows a plate or
 * a grenade (the fight, a shop preview, a loadout card) draws the same thing.
 */

const PLATE_BODY = new THREE.BoxGeometry(0.36, 0.06, 0.28);
const PLATE_STRIPE = new THREE.BoxGeometry(0.3, 0.012, 0.22);
const NADE_BODY = new THREE.SphereGeometry(0.075, 10, 8);
const NADE_PIN = new THREE.CylinderGeometry(0.012, 0.012, 0.05, 6);

const PLATE_MAT = new THREE.MeshStandardMaterial({ color: '#3a4350', metalness: 0.6, roughness: 0.45, emissive: '#3fb8ff', emissiveIntensity: 0.35 });
const PLATE_STRIPE_MAT = new THREE.MeshBasicMaterial({ color: '#7fd6ff' });
const NADE_MAT = new THREE.MeshStandardMaterial({ color: '#3f4a2c', roughness: 0.55, metalness: 0.2 });
/** Lying on the floor it glows a little, so a pickup catches the eye. */
const NADE_DROP_MAT = new THREE.MeshStandardMaterial({ color: '#4d5a34', roughness: 0.6, emissive: '#ffb347', emissiveIntensity: 0.25 });
const NADE_PIN_MAT = new THREE.MeshStandardMaterial({ color: '#b9b29a', metalness: 0.8, roughness: 0.35 });

/** An armor plate: the slab and its lit stripe. */
export function ArmorPlateModel(props: ThreeElements['group']) {
  return (
    <group {...props}>
      <mesh geometry={PLATE_BODY} material={PLATE_MAT} />
      <mesh geometry={PLATE_STRIPE} material={PLATE_STRIPE_MAT} position={[0, 0.035, 0]} />
    </group>
  );
}

/**
 * A frag grenade. `pickup` gives it the floor glow. Forwards its ref to the body
 * mesh so a frame loop can move and spin pooled copies directly.
 */
export const GrenadeModel = forwardRef<THREE.Mesh, ThreeElements['mesh'] & { pickup?: boolean }>(
  function GrenadeModel({ pickup = false, ...props }, ref) {
    return (
      <mesh ref={ref} geometry={NADE_BODY} material={pickup ? NADE_DROP_MAT : NADE_MAT} {...props}>
        <mesh geometry={NADE_PIN} material={NADE_PIN_MAT} position={[0, 0.085, 0]} />
      </mesh>
    );
  },
);
