'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { Rajdhani } from 'next/font/google'
import { Crosshair, Loader2, LogOut, Trophy, Users } from 'lucide-react'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { useResolvedAuth } from '@/hooks/useResolvedAuth'
import { useFfaSocket } from '@/hooks/useFfaSocket'
import { equippedGunId, equippedSidearmId } from '@/lib/guns'
import { retryImport } from '@/lib/retryImport'
import { GUN_CATALOG, STARTER_GUN_ID, type GunId } from '@/engine/combat/GunStats'
import type { FfaOpts, FfaUi } from '@/engine/scene/ValorScene'
import { FfaHud } from '@/engine/ui/FfaHud'
import LoadingScreen from '@/components/ui/LoadingScreen'
import Redirect from '@/components/ui/Redirect'
import { FfaStandings as Standings } from '@/components/multiplayer/FfaStandings'
import { FfaVictory } from '@/components/multiplayer/FfaVictory'
import { GameLoader } from '@/components/game/GameLoader'
import { ShotBackdrop } from '@/components/game/ShotBackdrop'
import { SHOTS } from '@/lib/loadingShots'

const WAITING_SHOTS = [SHOTS.town, SHOTS.port, SHOTS.farm, SHOTS.crossroads]

/** How long the winner screen holds over the map before the waiting room. */
const PODIUM_MS = 10_000

const tactical = Rajdhani({ subsets: ['latin'], weight: ['500', '600', '700'], variable: '--font-tactical', display: 'swap' })

const ValorScene = dynamic(
  () => retryImport(() => import('@/engine/scene/ValorScene')).then((m) => m.ValorScene),
  {
    ssr: false,
    // The page's GameLoader covers the download and the build.
    loading: () => <div className="fixed inset-0 bg-black" />,
  },
)

/** What a new player with only the starter pistol carries: an issued rifle. */
const ISSUED_PRIMARY: GunId = 'assault_rifle'

function clock(ms: number | null): string {
  if (ms == null) return '–'
  const s = Math.max(0, Math.ceil((ms - performance.now()) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * FREE-FOR-ALL — the match itself (full screen, outside the app layout like
 * co-op). Joins on arrival; the server says whether you're in this round or
 * queued for the next. While a round you're in is live, the game is mounted;
 * otherwise this page is the waiting room: the countdown, who's in, the last
 * round's table.
 */
export default function FfaPage() {
  const router = useRouter()
  const auth = useResolvedAuth()
  const storePlayer = usePlayerStore((s) => s.player)
  const playerSynced = usePlayerStore((s) => s.playerSynced)
  const inventory = usePlayerStore((s) => s.inventory)
  // Local testing only: `?dev_wallet=…&dev_token=…&dev_name=…` stands in for a
  // signed-in player against a local API. Never read outside `next dev`.
  const [dev, setDev] = useState<{ wallet: string; token: string; name: string } | null>(null)
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return
    const q = new URLSearchParams(window.location.search)
    const wallet = q.get('dev_wallet'), token = q.get('dev_token')
    if (wallet && token) setDev({ wallet, token, name: q.get('dev_name') ?? 'Tester' })
  }, [])
  const status = dev ? 'ready' : auth.status
  const address = dev ? dev.wallet : auth.address
  const player = dev ? ({ ...(storePlayer ?? {}), username: dev.name, character_name: dev.name, rank: storePlayer?.rank ?? 'Iron', xp: storePlayer?.xp ?? 0 } as NonNullable<typeof storePlayer>) : storePlayer
  const ffa = useFfaSocket(address ?? '', dev?.token)
  const [, tick] = useState(0)
  const [touch] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches)

  // Your own guns: what you equipped in the market. A starter pistol alone gets
  // an issued rifle as well, so nobody drops in with only a sidearm.
  const gun = useMemo<GunId>(() => {
    const g = equippedGunId(inventory)
    return g && g !== STARTER_GUN_ID ? g : ISSUED_PRIMARY
  }, [inventory])
  const sidearm = useMemo<GunId>(() => equippedSidearmId(inventory) ?? 'sidearm', [inventory])
  const name = player?.username || player?.character_name || 'Operator'

  // Join once we know who you are and what you carry.
  const joined = useRef(false)
  useEffect(() => {
    if (joined.current || !address || !player) return
    joined.current = true
    ffa.join(name, gun, sidearm)
  }, [address, player, ffa, name, gun, sidearm])

  // Fetch the game's code while you wait, so dropping in only has to build the world.
  useEffect(() => { void import('@/engine/scene/ValorScene').catch(() => {}) }, [])

  // Countdowns on the waiting screen.
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 500)
    return () => clearInterval(id)
  }, [])

  const ui = useRef<FfaUi>({ tags: [], take: false, medkit: false, nearWeapon: null })
  const { state } = ffa
  const opts = useMemo<FfaOpts | undefined>(() => {
    if (!address || !state.you) return undefined
    return {
      myId: state.you, world: ffa.world, spawn: ffa.spawn, names: ffa.names, drainEvents: ffa.drainEvents,
      sendState: ffa.sendState, sendHit: ffa.sendHit, takeHealth: ffa.takeHealth, takeWeapon: ffa.takeWeapon,
      applyMedkit: ffa.applyMedkit, ui,
    }
  }, [address, state.you, ffa.world, ffa.spawn, ffa.names, ffa.drainEvents, ffa.sendState, ffa.sendHit, ffa.takeHealth, ffa.takeWeapon, ffa.applyMedkit])

  // The round you were dropped into. When it ends, the map stays up behind the
  // winner screen for a few seconds (or until Continue) instead of cutting away.
  const [played, setPlayed] = useState<number | null>(null)
  const [podiumDone, setPodiumDone] = useState<number | null>(null)
  const liveAndIn = state.phase === 'live' && state.seated && !!opts
  useEffect(() => { if (liveAndIn) setPlayed(state.round) }, [liveAndIn, state.round])
  const resultsRound = state.phase === 'results' ? state.results?.round ?? null : null
  const podium = resultsRound != null && resultsRound === played && podiumDone !== resultsRound
  useEffect(() => {
    if (!podium || resultsRound == null) return
    if (document.pointerLockElement) document.exitPointerLock()
    const id = setTimeout(() => setPodiumDone(resultsRound), PODIUM_MS)
    return () => clearTimeout(id)
  }, [podium, resultsRound])

  // The loading screen, once per round you drop into (and again after a reload).
  // You can't be hurt until it lifts: `markReady` starts the spawn shield then.
  const [readyRound, setReadyRound] = useState<number | null>(null)
  const [loadedRound, setLoadedRound] = useState<number | null>(null)
  const onSceneReady = useCallback(() => setReadyRound(state.round), [state.round])
  const markReady = ffa.markReady
  const onLoaderDone = useCallback(() => { setLoadedRound(state.round); markReady() }, [state.round, markReady])

  const leave = useCallback(() => {
    ffa.leave()
    router.push('/multiplayer')
  }, [ffa, router])

  if (status === 'loading') return <LoadingScreen />
  if (status === 'unauthenticated' || !address) return <Redirect to="/" />
  if (!player && !playerSynced) return <LoadingScreen />
  if (!player) return <Redirect to="/" />

  if ((liveAndIn || podium) && opts) {
    return (
      <div className={tactical.variable} style={{ position: 'fixed', inset: 0 }}>
        <ValorScene
          key={`ffa-${state.round}`}
          ffa={opts}
          onReady={onSceneReady}
          walletAddress={address}
          accountRank={player.rank}
          accountXp={player.xp}
          equippedGun={gun}
          equippedSidearm={sidearm}
          onExit={leave}
        />
        {!podium && <FfaHud world={ffa.world} ui={ui} names={ffa.names} myId={state.you!} feed={state.feed} killTarget={state.killTarget} touch={touch} />}
        {!podium && loadedRound !== state.round && (
          <GameLoader
            key={`load-${state.round}`}
            mode="multiplayer"
            title="Open Ground"
            subtitle={`Round ${state.round} · first to ${state.killTarget} kills wins`}
            ready={readyRound === state.round}
            onDone={onLoaderDone}
          />
        )}
        {podium && state.results && (
          <FfaVictory results={state.results} me={state.you} killTarget={state.killTarget} nextIn={clock(state.nextAt)}
            onContinue={() => setPodiumDone(state.results!.round)} />
        )}
      </div>
    )
  }

  const seatedCount = state.roster.filter((r) => r.seated).length
  const queued = state.roster.length - seatedCount
  let headline: string
  let sub: string
  if (state.phase === 'idle' || state.phase === 'connecting') {
    headline = 'Connecting to the match server…'
    sub = 'Finding the next round.'
  } else if (state.phase === 'results') {
    const w = state.results?.winner
    headline = !w ? 'Round over: a draw' : w.id === state.you ? 'You won the round' : `${w.name} won the round`
    sub = `${w ? (state.results?.by === 'kills' ? `First to ${state.killTarget} kills. ` : 'Most kills when time ran out. ') : ''}Next lobby opens in ${clock(state.nextAt)}.`
  } else if (state.phase === 'live') {
    headline = 'Round in progress'
    sub = `You're queued for the next one. This round ends in ${clock(state.endsAt)}.`
  } else if (state.phase === 'countdown') {
    headline = state.seated ? `Dropping in ${clock(state.startsAt)}` : 'Round is full'
    sub = state.seated ? 'You have a seat. Get ready.' : `You're queued for the round after this one.`
  } else {
    headline = 'Waiting for players'
    sub = `The countdown starts at ${state.min} players (${seatedCount}/${state.min} here).`
  }

  return (
    <div className={`${tactical.variable} fixed inset-0 z-50 overflow-y-auto px-5`}
      style={{ background: '#04030c', paddingTop: 'calc(env(safe-area-inset-top, 0px) + 1.5rem)', paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 2rem)' }}>
      <div className="fixed inset-0"><ShotBackdrop shots={WAITING_SHOTS} blur={9} dim={0.62} /></div>
      <div className="relative max-w-lg mx-auto flex flex-col gap-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-amber-400">
            <Crosshair size={18} />
            <span className="text-xs font-black tracking-[0.3em]">FREE-FOR-ALL</span>
          </div>
          <button onClick={leave} className="flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-white">
            <LogOut size={14} /> Leave
          </button>
        </div>

        <div className="rounded-2xl border p-6 backdrop-blur-md" style={{ background: 'rgba(8,8,14,0.72)', borderColor: 'rgba(234,179,8,0.25)' }}>
          <div className="flex items-center gap-3">
            {(state.phase === 'idle' || state.phase === 'connecting' || state.phase === 'countdown') && <Loader2 size={20} className="animate-spin text-amber-400 shrink-0" />}
            <h1 className="font-display font-black text-2xl text-white">{headline}</h1>
          </div>
          <p className="text-slate-400 text-sm mt-2">{sub}</p>
          {state.error && <p className="text-red-400 text-sm mt-3">{state.error}</p>}
          <div className="mt-5 grid grid-cols-3 gap-2 text-center">
            <Stat label="In the round" value={`${seatedCount}/${state.max}`} />
            <Stat label="Queued" value={String(queued)} />
            <Stat label="To win" value={`${state.killTarget} kills`} />
          </div>
          <div className="mt-5 rounded-lg px-3 py-2 text-xs text-slate-400" style={{ background: 'rgba(255,255,255,0.03)' }}>
            You drop in with <span className="text-white font-bold">{GUN_CATALOG[gun]?.name ?? gun}</span> and <span className="text-white font-bold">{GUN_CATALOG[sidearm]?.name ?? sidearm}</span>.
            Guns you take off the floor are yours until you die or the round ends.
          </div>
        </div>

        {state.results && state.phase === 'results' && (
          <div className="rounded-2xl border p-5 backdrop-blur-md" style={{ background: 'rgba(8,8,14,0.72)', borderColor: 'rgba(148,163,184,0.15)' }}>
            <div className="flex items-center gap-2 text-amber-400 mb-3">
              <Trophy size={16} />
              <span className="text-xs font-black tracking-[0.2em]">
                {state.results.winner ? `${state.results.winner.name.toUpperCase()} WINS` : 'NO WINNER'}
              </span>
            </div>
            <Standings rows={state.results.standings} me={state.you} />
          </div>
        )}

        <div className="rounded-2xl border p-5 backdrop-blur-md" style={{ background: 'rgba(8,8,14,0.72)', borderColor: 'rgba(148,163,184,0.15)' }}>
          <div className="flex items-center gap-2 text-slate-300 mb-3">
            <Users size={16} />
            <span className="text-xs font-black tracking-[0.2em]">PLAYERS</span>
          </div>
          {state.roster.length === 0 && <p className="text-slate-500 text-sm">Nobody yet.</p>}
          <ul className="flex flex-col gap-1.5">
            {state.roster.map((r) => (
              <li key={r.id} className="flex items-center justify-between text-sm">
                <span className={r.id === state.you ? 'text-amber-400 font-bold' : 'text-slate-200'}>{r.name}{r.id === state.you ? ' (you)' : ''}</span>
                <span className="text-[10px] font-bold uppercase tracking-wider" style={{ color: r.seated ? '#10b981' : '#64748b' }}>
                  {!r.connected ? 'reconnecting' : r.seated ? 'in' : 'queued'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg py-2" style={{ background: 'rgba(255,255,255,0.03)' }}>
      <div className="text-white font-black text-lg">{value}</div>
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
    </div>
  )
}
