'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Shortest the cover stays up, so it reads as a beat rather than a flicker. */
export const DEPLOY_MIN_MS = 300;
/** Frames the world must have drawn (after the cover went up) before it lifts:
 *  the first frame at a new size rebuilds render targets and shadow maps, and the
 *  next couple settle the resize. */
export const DEPLOY_FRAMES = 3;

/**
 * Hold a loading cover over the scene until it is actually ready to look at.
 *
 * `framesRef` is bumped by the world's frame loop on every drawn frame. `deploy()`
 * puts the cover up and lifts it once BOTH at least DEPLOY_MIN_MS has passed and the
 * world has drawn DEPLOY_FRAMES frames since. Calling it again restarts the wait.
 */
export function useDeployGate(framesRef: React.MutableRefObject<number>) {
  const [deploying, setDeploying] = useState(true);
  const token = useRef(0);

  const deploy = useCallback(() => {
    const mine = ++token.current;
    setDeploying(true);
    const t0 = performance.now();
    const f0 = framesRef.current;
    const poll = () => {
      if (mine !== token.current) return; // a newer deploy took over
      if (framesRef.current - f0 >= DEPLOY_FRAMES && performance.now() - t0 >= DEPLOY_MIN_MS) setDeploying(false);
      else requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  }, [framesRef]);

  // Unmounting ends any wait in flight.
  useEffect(() => () => { token.current++; }, []);

  return { deploying, deploy };
}

/**
 * Full-screen "deploying" card: covers the scene while it builds (first entry, and
 * right after the phone turns to landscape), then fades out. Stays mounted so the
 * fade is a CSS transition, and stops catching touches the moment it starts fading.
 */
export function DeployCover({ visible, title, subtitle, fontFamily }: {
  visible: boolean;
  title?: string;
  subtitle?: string;
  fontFamily?: string;
}) {
  return (
    <div
      aria-hidden={!visible}
      style={{
        position: 'absolute', inset: 0, zIndex: 60,
        background: 'radial-gradient(circle at 50% 42%, #0b1018, #05070b)',
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14,
        color: '#cfe0ea', fontFamily, textAlign: 'center',
        opacity: visible ? 1 : 0, transition: visible ? 'none' : 'opacity .25s ease-out',
        pointerEvents: visible ? 'auto' : 'none',
      }}
    >
      <style>{'@keyframes vrs-deploy-spin{to{transform:rotate(360deg)}}@keyframes vrs-deploy-bar{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}'}</style>
      <div style={{ width: 34, height: 34, borderRadius: '50%', border: '2px solid rgba(255,255,255,.12)', borderTopColor: '#37d0e0', animation: 'vrs-deploy-spin .8s linear infinite' }} />
      <div style={{ fontSize: 13, letterSpacing: 6, color: '#37d0e0', fontWeight: 700 }}>DEPLOYING</div>
      {title && <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 4 }}>{title}</div>}
      {subtitle && <div style={{ fontSize: 11, letterSpacing: 3, color: '#7f8c99' }}>{subtitle}</div>}
      <div style={{ width: 160, height: 2, background: 'rgba(255,255,255,.08)', overflow: 'hidden', borderRadius: 2, marginTop: 4 }}>
        <div style={{ width: '40%', height: '100%', background: '#37d0e0', animation: 'vrs-deploy-bar 1s ease-in-out infinite' }} />
      </div>
    </div>
  );
}
