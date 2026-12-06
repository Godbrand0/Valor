/**
 * @module scene/shaderWarmup
 * @description Compile every shader (and upload every texture) the fight will
 * ever use BEFORE the fight, so nothing stalls the main thread mid-firefight.
 *
 * Why this exists: three.js compiles a material's program the first time an
 * object using it is DRAWN. Hidden things — the enemy pool before a wave, the
 * gun you haven't swapped to, grenade blasts, casings, drops — were all paying
 * that on first appearance. Profiled in a busy Endless room, 61% of main-thread
 * time during the wake-up was `getProgramInfoLog`; the program count climbed
 * 24 → 35 across the room waking, the first shot, the swap and the first grenade.
 * On a phone each of those is a visible freeze at the worst possible moment.
 *
 * How: one real frame, through the real pipeline (composer, render targets, shadow
 * pass), with every hidden mesh forced visible and frustum culling off. A real
 * frame rather than `renderer.compile()` because the program key depends on the
 * render target (tone mapping, colour space) the composer draws into, which
 * `compile()` outside a render doesn't see — it would warm the wrong variants.
 * Lights are left alone: their COUNT is part of every lit program's key, and the
 * scene toggles lights by intensity, never visibility, so today's set is the set.
 *
 * The canvas is transparent for that one frame, so the forced-visible junk is
 * never seen. Everything is restored at the start of the next frame.
 *
 * `variant` re-arms it: when the quality tier changes mid-fight (auto-degrade drops
 * the composer), every material needs a new program for the new render target —
 * measured as a second wave of ~12 compiles trickling in over the next shots. One
 * hidden frame right at the switch is cheaper than that.
 */
import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';

/** Frames to wait after mount so rigs, pools and materials are all in place. */
const SETTLE_FRAMES = 2;

export function useShaderWarmup(variant = ''): void {
  const { gl, scene } = useThree();
  const st = useRef({
    frame: 0,
    phase: 'wait' as 'wait' | 'forced' | 'done',
    forced: [] as THREE.Object3D[],
    culled: [] as THREE.Object3D[],
    opacity: '',
  });

  useEffect(() => {
    // With error checking on, every compile ends in a SYNCHRONOUS link-status +
    // info-log query, which blocks until the driver is done (and defeats
    // KHR_parallel_shader_compile). Keep it in dev, where a broken shader should
    // shout; production ships shaders that already compiled in dev.
    gl.debug.checkShaderErrors = process.env.NODE_ENV !== 'production';

    const s = st.current;
    const prev = scene.onBeforeRender;
    // onBeforeRender runs inside renderer.render() BEFORE culling, on every path:
    // the composer's passes and R3F's own render on the no-composer tier alike.
    scene.onBeforeRender = function (...args: Parameters<THREE.Object3D['onBeforeRender']>) {
      prev.apply(this, args);
      if (s.phase !== 'wait' || s.frame < SETTLE_FRAMES) return;
      scene.traverse((o) => {
        if ((o as THREE.Light).isLight) return;
        if (!o.visible) { o.visible = true; s.forced.push(o); }
        if (o.frustumCulled) { o.frustumCulled = false; s.culled.push(o); }
      });
      s.opacity = gl.domElement.style.opacity;
      gl.domElement.style.opacity = '0';
      s.phase = 'forced';
    };
    return () => {
      scene.onBeforeRender = prev;
      if (s.phase === 'forced') restore(s, gl);
    };
  }, [gl, scene]);

  // A new tier → a fresh warm-up (skipping the first render, which already ran).
  const lastVariant = useRef(variant);
  useEffect(() => {
    if (lastVariant.current === variant) return;
    lastVariant.current = variant;
    const s = st.current;
    if (s.phase === 'forced') restore(s, gl);
    s.phase = 'wait';
    s.frame = 0;
  }, [variant, gl]);

  // Priority 0 and called first in FpsWorld, so this restores before the frame
  // loop writes the new frame's visibility.
  useFrame(() => {
    const s = st.current;
    if (s.phase === 'wait') s.frame++;
    else if (s.phase === 'forced') restore(s, gl);
  });
}

function restore(
  s: { phase: string; forced: THREE.Object3D[]; culled: THREE.Object3D[]; opacity: string },
  gl: THREE.WebGLRenderer,
) {
  for (const o of s.forced) o.visible = false;
  for (const o of s.culled) o.frustumCulled = true;
  s.forced.length = 0;
  s.culled.length = 0;
  gl.domElement.style.opacity = s.opacity;
  s.phase = 'done';
}
