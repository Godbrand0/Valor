'use client'

import { useEffect, useRef, useState } from 'react'
import { GUN_CATALOG } from '@/engine/combat/GunStats'
import { FFA_MAX_PLAYERS } from '@/engine/fps/ffa'
import type { FfaUi } from '@/engine/scene/ValorScene'
import type { FfaFeedItem, FfaMe, FfaWorld } from '@/hooks/useFfaSocket'

const FONT = 'var(--font-tactical), ui-monospace, monospace'

interface Row { id: string; name: string; k: number; d: number }

/**
 * The free-for-all's own HUD, over the game's: the round clock, the top of the
 * table and where you sit in it, medkits, the kill feed, the "eliminated" card
 * while you wait to drop again, and the pickup prompt. It polls the socket's
 * world ref a few times a second (React never re-renders per snapshot) and owns
 * the name-tag elements the scene positions every frame.
 */
export function FfaHud({ world, ui, names, myId, feed, killTarget, touch }: {
  world: React.MutableRefObject<FfaWorld | null>
  ui: React.MutableRefObject<FfaUi>
  names: React.MutableRefObject<Map<string, string>>
  myId: string
  feed: FfaFeedItem[]
  killTarget: number
  touch: boolean
}) {
  const [view, setView] = useState<{ left: number; me: FfaMe | null; rows: Row[]; near: string | null }>({ left: 0, me: null, rows: [], near: null })
  const tagEls = useRef<(HTMLDivElement | null)[]>([])

  useEffect(() => {
    ui.current.tags = tagEls.current
    const id = setInterval(() => {
      const w = world.current
      if (!w) return
      const rows = w.players
        .map((p) => ({ id: p.id, name: names.current.get(p.id) ?? 'Operator', k: p.k, d: p.d }))
        .sort((a, b) => b.k - a.k || a.d - b.d)
      const near = ui.current.nearWeapon
      setView({ left: Math.max(0, w.left - (performance.now() / 1000 - w.at)), me: w.me, rows, near: near ? GUN_CATALOG[near]?.name ?? near : null })
    }, 150)
    return () => clearInterval(id)
  }, [world, ui, names])

  // G picks a gun up off the floor (V is already first/third person).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.code === 'KeyG' && !e.repeat) ui.current.take = true }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ui])

  const { me, rows, left, near } = view
  const mm = Math.floor(left / 60), ss = Math.floor(left % 60)
  const myRank = rows.findIndex((r) => r.id === myId) + 1
  const top = rows.slice(0, 4)
  const lastDeath = [...feed].reverse().find((f) => f.victim === myId)
  const now = performance.now()
  // The race to the kill target: you, the leader, and a warning near the end.
  const leader = rows[0]
  const myKills = me?.k ?? 0
  const leaderIsMe = !!leader && leader.id === myId
  const toWin = leader ? killTarget - leader.k : killTarget
  const matchPoint = leader && leader.k > 0 && toWin > 0 && toWin <= 5

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', fontFamily: FONT, color: '#e8eef4', zIndex: 5 }}>
      {/* Name tags, positioned by the scene. */}
      {Array.from({ length: FFA_MAX_PLAYERS - 1 }).map((_, i) => (
        <div key={i} ref={(el) => { tagEls.current[i] = el; ui.current.tags[i] = el }}
          style={{ position: 'absolute', left: 0, top: 0, opacity: 0, textAlign: 'center', willChange: 'transform', transition: 'opacity .12s' }}>
          <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1, color: '#ffb4a8', textShadow: '0 1px 2px #000' }} />
          <div style={{ width: 46, height: 3, margin: '2px auto 0', background: 'rgba(0,0,0,.55)', borderRadius: 2, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: '100%', background: '#ff5a47' }} />
          </div>
        </div>
      ))}

      {/* Round clock + kill target. */}
      <div style={{ position: 'absolute', top: 'calc(env(safe-area-inset-top, 0px) + 40px)', left: '50%', transform: 'translateX(-50%)', textAlign: 'center', background: 'rgba(6,10,14,.5)', border: '1px solid rgba(159,180,200,.14)', borderRadius: 8, padding: '5px 10px 7px' }}>
        <div style={{ fontSize: touch ? 15 : 18, fontWeight: 700, letterSpacing: 2, textShadow: '0 1px 3px #000' }}>
          {mm}:{String(ss).padStart(2, '0')}
        </div>
        <div style={{ fontSize: 9, letterSpacing: 2, color: '#9fb4c8' }}>FIRST TO {killTarget} KILLS WINS</div>
        <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 3, width: touch ? 130 : 170 }}>
          <RaceBar label="YOU" kills={myKills} target={killTarget} color="#eab308" />
          {leader && !leaderIsMe && leader.k > 0 && <RaceBar label={leader.name} kills={leader.k} target={killTarget} color="#ff5a47" />}
        </div>
        {matchPoint && (
          <div style={{ marginTop: 6, fontSize: touch ? 10 : 11, fontWeight: 700, letterSpacing: 2, color: leaderIsMe ? '#eab308' : '#ff5a47', textShadow: '0 1px 3px #000' }}>
            {leaderIsMe ? `${toWin} MORE TO WIN` : `${leader.name.toUpperCase()} NEEDS ${toWin}`}
          </div>
        )}
      </div>

      {/* The table: top four, and you. */}
      <div style={{ position: 'absolute', top: 'calc(env(safe-area-inset-top, 0px) + 10px)', right: 'calc(env(safe-area-inset-right, 0px) + 10px)', minWidth: touch ? 128 : 170, background: 'rgba(6,10,14,.55)', border: '1px solid rgba(159,180,200,.18)', borderRadius: 6, padding: '6px 8px', fontSize: touch ? 10 : 12 }}>
        {top.map((r, i) => (
          <div key={r.id} style={{ display: 'flex', gap: 6, color: r.id === myId ? '#eab308' : undefined }}>
            <span style={{ width: 12, color: '#6f7d8c' }}>{i + 1}</span>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: touch ? 70 : 100 }}>{r.name}</span>
            <span>{r.k}</span>
          </div>
        ))}
        {myRank > 4 && me && (
          <div style={{ display: 'flex', gap: 6, color: '#eab308', borderTop: '1px solid rgba(159,180,200,.15)', marginTop: 3, paddingTop: 3 }}>
            <span style={{ width: 12 }}>{myRank}</span><span style={{ flex: 1 }}>You</span><span>{me.k}</span>
          </div>
        )}
        {me && <div style={{ marginTop: 4, fontSize: 9, letterSpacing: 1, color: '#9fb4c8' }}>K {me.k} · D {me.d} · {rows.length} IN</div>}
      </div>

      {/* Kill feed. */}
      <div style={{ position: 'absolute', top: touch ? 96 : 130, right: 'calc(env(safe-area-inset-right, 0px) + 10px)', display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-end' }}>
        {feed.filter((f) => now - f.at < 7000).slice(-5).map((f) => (
          <div key={f.key} style={{ fontSize: touch ? 10 : 12, background: 'rgba(6,10,14,.55)', padding: '2px 7px', borderRadius: 4 }}>
            <span style={{ color: f.killer === myId ? '#eab308' : '#e8eef4' }}>{f.killerName}</span>
            <span style={{ color: '#6f7d8c', margin: '0 6px' }}>{GUN_CATALOG[f.gun]?.name ?? f.gun}{f.head ? ' · HEAD' : ''}</span>
            <span style={{ color: f.victim === myId ? '#ff5a47' : '#e8eef4' }}>{f.victimName}</span>
          </div>
        ))}
      </div>

      {/* Medkits carried (H to use one). */}
      {me && (
        <div style={{ position: 'absolute', left: 'calc(env(safe-area-inset-left, 0px) + 12px)', bottom: touch ? 'auto' : 92, top: touch ? 128 : 'auto', fontSize: touch ? 11 : 13, background: 'rgba(6,10,14,.55)', padding: '4px 9px', borderRadius: 5, border: '1px solid rgba(255,90,71,.3)' }}>
          <span style={{ color: '#ff5a47', fontWeight: 700 }}>✚ {me.med}</span>
          {!touch && <span style={{ color: '#6f7d8c', marginLeft: 6 }}>H to heal</span>}
        </div>
      )}

      {/* A gun within reach. */}
      {near && me?.al && !touch && (
        <div style={{ position: 'absolute', left: '50%', top: '62%', transform: 'translateX(-50%)', fontSize: 14, letterSpacing: 2, background: 'rgba(6,10,14,.7)', padding: '6px 14px', borderRadius: 5, border: '1px solid rgba(234,179,8,.4)' }}>
          <span style={{ color: '#eab308', fontWeight: 700 }}>[G]</span> TAKE {near.toUpperCase()}
        </div>
      )}

      {/* Touch: take the gun, use a medkit. */}
      {touch && me?.al && (
        <div style={{ position: 'absolute', right: 'calc(env(safe-area-inset-right, 0px) + 170px)', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 150px)', display: 'flex', flexDirection: 'column', gap: 8, pointerEvents: 'auto' }}>
          {near && (
            <button onTouchStart={(e) => { e.preventDefault(); ui.current.take = true }} onClick={() => { ui.current.take = true }}
              style={{ fontFamily: FONT, fontSize: 11, letterSpacing: 1, color: '#eab308', background: 'rgba(6,10,14,.7)', border: '1px solid rgba(234,179,8,.6)', borderRadius: 6, padding: '8px 10px' }}>
              TAKE {near.toUpperCase()}
            </button>
          )}
          {me.med > 0 && me.hp < 100 && (
            <button onTouchStart={(e) => { e.preventDefault(); ui.current.medkit = true }} onClick={() => { ui.current.medkit = true }}
              style={{ fontFamily: FONT, fontSize: 11, letterSpacing: 1, color: '#ff5a47', background: 'rgba(6,10,14,.7)', border: '1px solid rgba(255,90,71,.6)', borderRadius: 6, padding: '8px 10px' }}>
              ✚ HEAL ({me.med})
            </button>
          )}
        </div>
      )}

      {/* Spawn shield. */}
      {me?.al && me.shield && (
        <div style={{ position: 'absolute', left: '50%', top: '30%', transform: 'translateX(-50%)', fontSize: 11, letterSpacing: 3, color: '#37d0e0' }}>
          SPAWN SHIELD · FIRE TO DROP IT
        </div>
      )}

      {/* Dead: who got you, and when you drop again. */}
      {me && !me.al && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'radial-gradient(ellipse at center, rgba(40,0,0,.25), rgba(0,0,0,.55))' }}>
          <div style={{ fontSize: touch ? 22 : 30, fontWeight: 700, letterSpacing: 6, color: '#ff5a47' }}>ELIMINATED</div>
          {lastDeath && (
            <div style={{ marginTop: 8, fontSize: 13, letterSpacing: 2, color: '#e8eef4' }}>
              by {lastDeath.killerName} · {GUN_CATALOG[lastDeath.gun]?.name ?? lastDeath.gun}{lastDeath.head ? ' · headshot' : ''}
            </div>
          )}
          <div style={{ marginTop: 14, fontSize: 12, letterSpacing: 3, color: '#9fb4c8' }}>
            DROPPING IN AGAIN {me.respawn_in != null ? `IN ${Math.max(0, Math.ceil(me.respawn_in))}` : 'NOW'}
          </div>
          <div style={{ marginTop: 6, fontSize: 10, letterSpacing: 2, color: '#6f7d8c' }}>with your own gun · picked-up guns don&apos;t come back with you</div>
        </div>
      )}
    </div>
  )
}

/** One runner in the race to the kill target: name, a bar, kills/target. */
function RaceBar({ label, kills, target, color }: { label: string; kills: number; target: number; color: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 9, letterSpacing: 1 }}>
      <span style={{ width: 44, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color, textShadow: '0 1px 2px #000' }}>{label}</span>
      <div style={{ flex: 1, height: 4, background: 'rgba(0,0,0,.5)', borderRadius: 2, overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${Math.min(100, (kills / target) * 100)}%`, background: color, transition: 'width .3s' }} />
      </div>
      <span style={{ width: 30, color: '#e8eef4', textShadow: '0 1px 2px #000' }}>{kills}/{target}</span>
    </div>
  )
}
