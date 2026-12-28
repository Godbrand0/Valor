'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { motion } from 'framer-motion'
import { Crosshair, Swords, Timer, Trophy, Users, UsersRound, HeartPulse, MapPin, Repeat, ChevronRight, Eye } from 'lucide-react'
import { useResolvedAuth } from '@/hooks/useResolvedAuth'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { FfaStandings } from '@/components/multiplayer/FfaStandings'
import { useFfaStatus, mmss } from '@/hooks/useFfaStatus'
import { ShotBackdrop } from '@/components/game/ShotBackdrop'
import { SHOTS } from '@/lib/loadingShots'

const CARD_SHOTS = [SHOTS.port, SHOTS.town, SHOTS.farm, SHOTS.trail]

/**
 * MULTIPLAYER — the free-for-all. One round at a time on the open map (trail,
 * farm, town, port). The card shows the round that's on or about to start, how
 * full it is, and whether you can still get in; JOIN takes you to /ffa, which
 * seats you in it or queues you for the next.
 */
export default function MultiplayerPage() {
  const router = useRouter()
  const { status: auth, address } = useResolvedAuth()
  const player = usePlayerStore((s) => s.player)
  const signedIn = auth === 'ready' && !!address && !!player
  const { data, error, isLoading } = useFfaStatus()
  const [, tick] = useState(0)
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(id) }, [])

  // Seconds left on whatever clock the server gave, counted down locally between polls.
  const left = (secs?: number) => (data && secs != null ? Math.max(0, secs - (performance.now() - data.fetchedAt) / 1000) : null)
  const unavailable = error instanceof Error && error.message === 'unavailable'

  let title = 'Free-for-all'
  let line = ''
  let badge: { text: string; color: string } | null = null
  if (data) {
    if (data.phase === 'lobby') {
      line = data.seated >= data.min ? 'Starting shortly.' : `Waiting for players: the countdown starts at ${data.min} (${data.seated} in).`
      badge = { text: 'Open', color: '#10b981' }
    } else if (data.phase === 'countdown') {
      title = `Next round in ${mmss(left(data.starts_in) ?? 0)}`
      line = 'Join now to drop in when it starts.'
      badge = { text: 'Starting', color: '#eab308' }
    } else if (data.phase === 'live') {
      const window = left(data.join_closes_in) ?? 0
      const lead = data.leaders[0]
      title = lead && lead.kills > 0 ? `Round ${data.round} live · ${lead.name} leads ${lead.kills}/${data.kill_target}` : `Round ${data.round} live · ${mmss(left(data.ends_in) ?? 0)} left`
      line = data.joinable_now
        ? `Late joiners drop straight in for another ${mmss(window)}.`
        : data.seated >= data.max ? 'The round is full. Join the queue to play the next one.' : 'The join window has closed. Join the queue to play the next one.'
      badge = { text: 'Live', color: '#ef4444' }
    } else {
      title = 'Round just ended'
      line = `The next lobby opens in ${mmss(left(data.next_in) ?? 0)}.`
      badge = { text: 'Results', color: '#94a3b8' }
    }
  }
  const joinLabel = !data ? 'Join' : data.joinable_now ? (data.phase === 'live' ? 'Drop in now' : 'Join this round') : 'Join the queue'

  return (
    <div className="container mx-auto px-4 max-w-3xl py-6 md:py-10 pb-24 flex flex-col gap-6">
      <div>
        <h1 className="font-display font-black text-3xl text-white">Multiplayer</h1>
        <p className="text-slate-500 text-sm mt-1">Everyone against everyone on the open map: the trail, the farm, the town and the port.</p>
        <p className="mt-2 inline-flex items-center gap-1.5 text-sm font-bold text-amber-400">
          <Trophy size={14} /> First to {data?.kill_target ?? 25} kills wins the round.
        </p>
      </div>

      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
        className="relative overflow-hidden rounded-2xl border p-6"
        style={{ background: 'rgba(8,8,14,0.92)', borderColor: 'rgba(234,179,8,0.3)' }}>
        <ShotBackdrop shots={CARD_SHOTS} blur={6} dim={0.72} />
        <div className="absolute inset-0 pointer-events-none" style={{ background: 'radial-gradient(ellipse 70% 90% at 0% 0%, rgba(234,179,8,0.10), transparent)' }} />
        <div className="relative flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0" style={{ background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.25)' }}>
                <Crosshair size={24} className="text-amber-400" strokeWidth={1.5} />
              </div>
              <div>
                <p className="font-display font-black text-white text-xl">{title}</p>
                <p className="text-slate-400 text-sm mt-0.5">
                  {isLoading ? 'Checking the match server…' : unavailable ? 'Multiplayer is coming to this server soon.' : error ? 'Could not reach the match server. Retrying…' : line}
                </p>
              </div>
            </div>
            {badge && (
              <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider shrink-0" style={{ background: `${badge.color}22`, color: badge.color }}>{badge.text}</span>
            )}
          </div>

          {data && (
            <div>
              <div className="flex justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                <span className="flex items-center gap-1"><Users size={12} /> {data.seated}/{data.max} in the round</span>
                {data.queued > 0 && <span>{data.queued} queued</span>}
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,0.06)' }}>
                <div className="h-full rounded-full" style={{ width: `${(data.seated / data.max) * 100}%`, background: '#eab308' }} />
              </div>
            </div>
          )}

          {data && data.phase === 'live' && data.leaders.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {data.leaders.slice(0, 3).map((l, i) => (
                <span key={l.id} className="text-xs px-2 py-1 rounded" style={{ background: 'rgba(255,255,255,0.04)' }}>
                  <span className="text-slate-500 mr-1">{i + 1}</span><span className="text-white font-bold">{l.name}</span><span className="text-amber-400 ml-1.5">{l.kills}</span>
                </span>
              ))}
            </div>
          )}

          <div className="flex gap-2">
            <button
              disabled={!signedIn || !data}
              onClick={() => router.push('/ffa')}
              className="flex-1 py-3 rounded-xl font-black uppercase tracking-[0.15em] text-sm transition-all disabled:opacity-40"
              style={{ background: '#eab308', color: '#0a0a0a' }}>
              {signedIn ? joinLabel : 'Sign in to play'}
            </button>
            {data && (
              <Link href="/multiplayer/live"
                className="flex items-center justify-center gap-1.5 px-4 rounded-xl font-black uppercase tracking-[0.12em] text-xs border transition-colors hover:border-amber-400 hover:text-amber-400 text-slate-200"
                style={{ borderColor: 'rgba(234,179,8,0.35)', background: 'rgba(234,179,8,0.05)' }}>
                <Eye size={15} /> {data.phase === 'live' ? 'Watch' : 'Details'}
              </Link>
            )}
          </div>
          <p className="text-[11px] text-slate-500 -mt-2 text-center">Solo only for now. You play this round if there&apos;s a seat and the join window is open; otherwise you&apos;re seated for the next.</p>
        </div>
      </motion.div>

      <div className="grid sm:grid-cols-2 gap-3">
        <Rule icon={MapPin} title="Random drops" body="Everyone lands somewhere different: a few in the same spot, or one alone. Dying drops you somewhere new." />
        <Rule icon={Crosshair} title="Your gun, then theirs" body="You drop with your own loadout. Anyone you take down leaves their gun on the floor: take it (G) for the rest of this life." />
        <Rule icon={HeartPulse} title="Health on the map" body="Medkits lie all over the map. Carry as many as you find and heal with H (or the HEAL button)." />
        <Rule icon={Timer} title={`First to ${data?.kill_target ?? 25} kills wins`} body={`Reach ${data?.kill_target ?? 25} kills before anyone else to win. If ${data ? Math.round(data.round_secs / 60) : 15} minutes pass first, most kills wins. You're back in 5 seconds after a death.`} />
      </div>

      {data?.last_results && data.last_results.standings.length > 0 && (
        <div className="rounded-2xl border p-5" style={{ background: 'rgba(8,8,14,0.9)', borderColor: 'rgba(148,163,184,0.15)' }}>
          <div className="flex items-center gap-2 text-amber-400 mb-3">
            <Trophy size={16} />
            <span className="text-xs font-black tracking-[0.2em]">LAST ROUND{data.last_results.winner ? ` · ${data.last_results.winner.name.toUpperCase()} WON` : ''}</span>
          </div>
          <FfaStandings rows={data.last_results.standings.slice(0, 8)} me={address?.toLowerCase()} />
        </div>
      )}

      <div>
        <p className="text-[11px] font-black uppercase tracking-[0.2em] text-slate-500 mb-2">Other ways to play with people</p>
        <div className="grid sm:grid-cols-3 gap-2">
          <OtherMode href="/faceoff" icon={Swords} title="Face-Off" body="Live 1v1, free or staked" />
          <OtherMode href="/duels" icon={Repeat} title="Duels" body="Async challenges" />
          <OtherMode href="/endless/coop" icon={UsersRound} title="Co-op" body="Waves with a party" />
        </div>
      </div>
    </div>
  )
}

function Rule({ icon: Icon, title, body }: { icon: typeof Crosshair; title: string; body: string }) {
  return (
    <div className="rounded-xl border p-4 flex gap-3" style={{ background: 'rgba(8,8,14,0.85)', borderColor: 'rgba(148,163,184,0.12)' }}>
      <Icon size={18} className="text-amber-400 shrink-0 mt-0.5" />
      <div>
        <p className="text-white font-bold text-sm">{title}</p>
        <p className="text-slate-500 text-xs mt-0.5 leading-relaxed">{body}</p>
      </div>
    </div>
  )
}

function OtherMode({ href, icon: Icon, title, body }: { href: string; icon: typeof Crosshair; title: string; body: string }) {
  return (
    <Link href={href} className="group rounded-xl border px-4 py-3 flex items-center gap-3 transition-colors hover:border-slate-500"
      style={{ background: 'rgba(8,8,14,0.85)', borderColor: 'rgba(148,163,184,0.12)' }}>
      <Icon size={16} className="text-slate-400 shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-white font-bold text-sm">{title}</p>
        <p className="text-slate-500 text-[11px]">{body}</p>
      </div>
      <ChevronRight size={14} className="text-slate-600 group-hover:text-white" />
    </Link>
  )
}
