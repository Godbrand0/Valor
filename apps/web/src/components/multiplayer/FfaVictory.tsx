'use client'

import { motion } from 'framer-motion'
import { Crown, Trophy } from 'lucide-react'
import type { FfaResults } from '@/hooks/useFfaSocket'

const FONT = 'var(--font-tactical), ui-monospace, monospace'

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}

/**
 * The end of a free-for-all, over the frozen map: VICTORY if you won, who won
 * if you didn't, a draw if nobody scored, then the top three and where you
 * finished. Continue (or the timer in the page) moves on to the waiting room.
 */
export function FfaVictory({ results, me, killTarget, nextIn, onContinue }: {
  results: FfaResults
  me: string | null
  killTarget: number
  nextIn: string
  onContinue: () => void
}) {
  const { winner, standings, by } = results
  const won = !!winner && winner.id === me
  const myPlace = standings.findIndex((s) => s.id === me) + 1
  const mine = standings[myPlace - 1]
  const accent = won ? '#eab308' : winner ? '#e8eef4' : '#9fb4c8'

  const title = won ? 'VICTORY' : winner ? `${winner.name.toUpperCase()} WINS` : 'DRAW'
  const how = !winner
    ? 'Time ran out before anyone scored.'
    : by === 'kills'
      ? (won ? `You reached ${killTarget} kills first.` : `First to ${killTarget} kills.`)
      : `Most kills when time ran out (${winner.kills}).`

  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, fontFamily: FONT, color: '#e8eef4',
      background: won ? 'radial-gradient(ellipse at center, rgba(234,179,8,.18), rgba(0,0,0,.78) 70%)' : 'radial-gradient(ellipse at center, rgba(20,26,34,.5), rgba(0,0,0,.8) 70%)' }}>
      <motion.div initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.35 }}
        style={{ width: '100%', maxWidth: 380, textAlign: 'center' }}>
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8, color: accent }}>
          {won ? <Crown size={40} strokeWidth={1.5} /> : <Trophy size={32} strokeWidth={1.5} />}
        </div>
        <div style={{ fontSize: won ? 'clamp(34px, 9vw, 52px)' : 'clamp(24px, 7vw, 36px)', fontWeight: 700, letterSpacing: won ? 10 : 5, color: accent, textShadow: '0 2px 12px rgba(0,0,0,.6)', lineHeight: 1.1 }}>
          {title}
        </div>
        <div style={{ marginTop: 8, fontSize: 13, letterSpacing: 1.5, color: '#9fb4c8' }}>{how}</div>
        {mine && !won && (
          <div style={{ marginTop: 4, fontSize: 13, letterSpacing: 1.5 }}>
            You finished <span style={{ color: '#eab308', fontWeight: 700 }}>{ordinal(myPlace)}</span> of {standings.length} with {mine.kills} kill{mine.kills === 1 ? '' : 's'}.
          </div>
        )}

        <div style={{ marginTop: 18, background: 'rgba(6,10,14,.7)', border: '1px solid rgba(159,180,200,.18)', borderRadius: 8, padding: '8px 12px', textAlign: 'left' }}>
          {standings.slice(0, 3).map((s, i) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0', fontSize: 14, color: s.id === me ? '#eab308' : undefined }}>
              <span style={{ width: 16, color: i === 0 ? '#eab308' : '#6f7d8c', fontWeight: 700 }}>{i + 1}</span>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}{s.id === me ? ' (you)' : ''}</span>
              <span style={{ fontWeight: 700 }}>{s.kills}</span>
              <span style={{ color: '#6f7d8c', fontSize: 11, width: 34, textAlign: 'right' }}>{s.deaths}D</span>
            </div>
          ))}
          {myPlace > 3 && mine && (
            <div style={{ display: 'flex', gap: 10, padding: '4px 0', fontSize: 14, color: '#eab308', borderTop: '1px solid rgba(159,180,200,.15)', marginTop: 2 }}>
              <span style={{ width: 16, fontWeight: 700 }}>{myPlace}</span><span style={{ flex: 1 }}>You</span>
              <span style={{ fontWeight: 700 }}>{mine.kills}</span>
              <span style={{ color: '#6f7d8c', fontSize: 11, width: 34, textAlign: 'right' }}>{mine.deaths}D</span>
            </div>
          )}
        </div>

        <button onClick={onContinue}
          style={{ marginTop: 18, width: '100%', fontFamily: FONT, fontSize: 14, fontWeight: 700, letterSpacing: 3, padding: '11px 0', borderRadius: 8, border: 'none', cursor: 'pointer', background: '#eab308', color: '#0a0a0a' }}>
          CONTINUE
        </button>
        <div style={{ marginTop: 8, fontSize: 11, letterSpacing: 2, color: '#6f7d8c' }}>NEXT LOBBY IN {nextIn}</div>
      </motion.div>
    </div>
  )
}
