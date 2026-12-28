'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { pickShots, pickTips, type LoaderMode, type LoadingShot } from '@/lib/loadingShots'

const FONT = 'var(--font-tactical), ui-sans-serif, system-ui, sans-serif'
/** Each screenshot holds this long before the next fades in. */
export const SLIDE_MS = 1900
/** The loader always shows at least this many screenshots… */
const MIN_SLIDES = 2
/** …and never finishes before the game says it is ready (it has built the world
 *  and drawn frames). If that never comes, it gets out of the way after this. */
const FAILSAFE_MS = 45_000
const FADE_MS = 450

const MODE_LABEL: Record<LoaderMode, string> = {
  multiplayer: 'Multiplayer · Free-for-all',
  campaign: 'Campaign',
  seasonal: 'Seasonal campaign',
  endless: 'Endless',
}

/**
 * The loading screen for entering a game: a slideshow of in-game screenshots
 * with the mode, the map and a tip, over a progress bar. The bar creeps toward
 * 90% on its own and only fills (and the loader only lifts) once `ready` is
 * true, so the player never lands on a half-built scene. Mount it on top of the
 * game while the game loads underneath; it unmounts itself via `onDone`.
 */
export function GameLoader({ mode, title, subtitle, ready, first, onDone }: {
  mode: LoaderMode
  title: string
  subtitle?: string
  /** The game has built its world and drawn its first frames. */
  ready: boolean
  /** A shot to lead with (e.g. the campaign op's own zone). */
  first?: LoadingShot
  onDone?: () => void
}) {
  const shots = useMemo(() => pickShots(mode, 3, first), [mode, first])
  const tips = useMemo(() => pickTips(mode, 3), [mode])
  const t0 = useRef(0)
  const [now, setNow] = useState(0)
  const [doneAt, setDoneAt] = useState<number | null>(null)
  const [gone, setGone] = useState(false)

  // Warm the images so each slide is there when it fades in.
  useEffect(() => { for (const s of shots) { const i = new Image(); i.src = s.src } }, [shots])

  useEffect(() => {
    t0.current = performance.now()
    const id = setInterval(() => setNow(performance.now() - t0.current), 60)
    return () => clearInterval(id)
  }, [])

  // Finish once the game is ready AND the minimum slides have shown (or the failsafe trips).
  useEffect(() => {
    if (doneAt != null) return
    if ((ready && now >= SLIDE_MS * MIN_SLIDES) || now >= FAILSAFE_MS) setDoneAt(now)
  }, [ready, now, doneAt])

  useEffect(() => {
    if (doneAt == null) return
    const id = setTimeout(() => { setGone(true); onDone?.() }, 350 + FADE_MS)
    return () => clearTimeout(id)
  }, [doneAt, onDone])

  if (gone) return null

  const slide = Math.min(shots.length - 1, Math.floor(now / SLIDE_MS)) // stops on the last one, no loop back
  // Creep toward 90% while loading; fill the rest once ready.
  const creep = 0.9 * (1 - Math.exp(-now / 2600))
  const progress = doneAt != null ? Math.min(1, creep + (1 - creep) * Math.min(1, (now - doneAt) / 300)) : creep
  const fading = doneAt != null && now - doneAt > 350
  const status = doneAt != null ? 'Dropping in' : ready ? 'Almost there' : progress < 0.35 ? 'Loading the game' : progress < 0.7 ? 'Building the world' : 'Placing operators'
  const tip = tips[Math.min(tips.length - 1, slide)]

  return (
    <div
      role="status"
      aria-label={`Loading ${title}`}
      style={{
        position: 'fixed', inset: 0, zIndex: 100, background: '#05070b', overflow: 'hidden', fontFamily: FONT, color: '#e8eef4',
        opacity: fading ? 0 : 1, transition: `opacity ${FADE_MS}ms ease-out`, pointerEvents: fading ? 'none' : 'auto',
      }}
    >
      <style>{`
        @keyframes vl-kb { from { transform: scale(1.04) translate3d(0,0,0) } to { transform: scale(1.14) translate3d(-1.5%,-1%,0) } }
        @keyframes vl-spin { to { transform: rotate(360deg) } }
      `}</style>

      {/* The slides: crossfade, each slowly pushing in. */}
      {shots.map((s, i) => (
        <div key={s.src} style={{ position: 'absolute', inset: 0, opacity: i === slide ? 1 : 0, transition: 'opacity 900ms ease-in-out' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={s.src} alt="" draggable={false}
            style={{ width: '100%', height: '100%', objectFit: 'cover', animation: i <= slide ? `vl-kb ${SLIDE_MS * 2.2}ms ease-out forwards` : undefined }} />
        </div>
      ))}

      {/* Legibility: dark at the bottom where the text sits, a touch at the top. */}
      <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to top, rgba(4,6,10,.94) 0%, rgba(4,6,10,.55) 34%, rgba(4,6,10,0) 60%), linear-gradient(to bottom, rgba(4,6,10,.55), rgba(4,6,10,0) 22%)' }} />

      {/* Where this shot is. */}
      <div style={{ position: 'absolute', top: 'calc(env(safe-area-inset-top, 0px) + 16px)', right: 'calc(env(safe-area-inset-right, 0px) + 18px)', display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, letterSpacing: 3, textTransform: 'uppercase', color: '#cfe0ea' }}>
        <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#eab308' }} />
        {shots[slide]?.place}
        <span style={{ display: 'flex', gap: 4, marginLeft: 6 }}>
          {shots.map((s, i) => <span key={s.src} style={{ width: i === slide ? 14 : 5, height: 3, borderRadius: 2, background: i === slide ? '#eab308' : 'rgba(255,255,255,.3)', transition: 'width .3s' }} />)}
        </span>
      </div>

      {/* Mode, map, tip, bar. */}
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '0 clamp(16px, 5vw, 56px) calc(env(safe-area-inset-bottom, 0px) + clamp(16px, 4vh, 40px))' }}>
        <div style={{ fontSize: 11, letterSpacing: 4, textTransform: 'uppercase', color: '#eab308', fontWeight: 700 }}>{MODE_LABEL[mode]}</div>
        <div style={{ fontSize: 'clamp(26px, 6vw, 52px)', fontWeight: 700, letterSpacing: 'clamp(2px, .6vw, 6px)', lineHeight: 1.05, marginTop: 4, textShadow: '0 2px 16px rgba(0,0,0,.5)' }}>{title}</div>
        {subtitle && <div style={{ fontSize: 'clamp(12px, 1.6vw, 15px)', letterSpacing: 2, color: '#9fb4c8', marginTop: 6 }}>{subtitle}</div>}

        <div key={tip} style={{ marginTop: 'clamp(14px, 3vh, 26px)', fontSize: 'clamp(12px, 1.5vw, 14px)', color: '#cfe0ea', maxWidth: 560, display: 'flex', gap: 8 }}>
          <span style={{ color: '#eab308', fontWeight: 700, letterSpacing: 2, flexShrink: 0 }}>TIP</span>
          <span>{tip}</span>
        </div>

        <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 14, height: 14, borderRadius: '50%', border: '2px solid rgba(255,255,255,.15)', borderTopColor: '#eab308', animation: 'vl-spin .8s linear infinite', flexShrink: 0 }} />
          <div style={{ flex: 1, height: 4, borderRadius: 2, background: 'rgba(255,255,255,.1)', overflow: 'hidden' }}>
            <div style={{ width: `${(progress * 100).toFixed(1)}%`, height: '100%', background: 'linear-gradient(90deg, #ca8a04, #eab308)', borderRadius: 2, boxShadow: '0 0 10px rgba(234,179,8,.5)' }} />
          </div>
          <div style={{ fontSize: 11, letterSpacing: 2, color: '#9fb4c8', minWidth: 132, textAlign: 'right', textTransform: 'uppercase' }}>
            {status} <span style={{ color: '#e8eef4', fontWeight: 700 }}>{Math.floor(progress * 100)}%</span>
          </div>
        </div>
      </div>
    </div>
  )
}
