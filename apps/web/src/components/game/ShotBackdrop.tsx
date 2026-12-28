'use client'

import { useEffect, useState } from 'react'
import type { LoadingShot } from '@/lib/loadingShots'

/**
 * In-game screenshots as a soft, blurred, darkened backdrop that slowly cycles,
 * for pages that lay information over the game's look (the multiplayer waiting
 * room, the round card, the watch page). Fills its nearest positioned parent.
 */
export function ShotBackdrop({ shots, every = 7000, blur = 10, dim = 0.5, className }: {
  shots: LoadingShot[]
  every?: number
  /** px of blur. */
  blur?: number
  /** 0 = untouched, 1 = black. */
  dim?: number
  className?: string
}) {
  const [i, setI] = useState(0)
  useEffect(() => {
    if (shots.length < 2) return
    const id = setInterval(() => setI((n) => (n + 1) % shots.length), every)
    return () => clearInterval(id)
  }, [shots.length, every])

  return (
    <div aria-hidden className={className} style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      {shots.map((s, k) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={s.src} src={s.src} alt="" draggable={false} loading={k === 0 ? 'eager' : 'lazy'}
          style={{
            position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover',
            filter: `blur(${blur}px) saturate(1.1)`, transform: 'scale(1.12)',
            opacity: k === i ? 1 : 0, transition: 'opacity 1.6s ease-in-out',
          }} />
      ))}
      <div style={{ position: 'absolute', inset: 0, background: `rgba(4,3,12,${dim})` }} />
    </div>
  )
}
