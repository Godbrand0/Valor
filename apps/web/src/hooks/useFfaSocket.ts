'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'
import { useAuthedFetch } from '@/hooks/useAuthedFetch'
import type { GunId } from '@/engine/combat/GunStats'

// ── Wire types (apps/api/src/services/ffa_server.rs) ──────────────────────────

/** Another player's body, as the server last heard it. */
export interface FfaBody {
  id: string
  x: number; y: number; z: number
  dx: number; dy: number; dz: number
  /** crouch 0..1 */ c: number
  /** feet height */ f: number
  /** firing */ fi: boolean
  /** gun in hand */ g: GunId
  al: boolean
  hp: number
  k: number
  d: number
}

/** Your own numbers, as the server keeps them. */
export interface FfaMe {
  hp: number
  al: boolean
  med: number
  guns: GunId[]
  seq: number
  k: number
  d: number
  respawn_in: number | null
  shield: boolean
}

export interface FfaHealthPack { id: number; x: number; z: number }
export interface FfaWeaponDrop { id: number; g: GunId; x: number; y: number; z: number }

/** One server snapshot of the round, ~20 a second. `at` is when it arrived (s). */
export interface FfaWorld {
  left: number
  players: FfaBody[]
  health: FfaHealthPack[]
  weapons: FfaWeaponDrop[]
  me: FfaMe
  at: number
}

export interface FfaSpawn { seq: number; x: number; z: number; zone: string; guns: GunId[]; hp: number }

/** Things that happened, for the frame loop to react to (drained each frame). */
export type FfaEvent =
  | { type: 'hurt'; by: string; from: [number, number]; dmg: number; part: 'head' | 'torso' | 'arm' | 'leg'; hp: number }
  | { type: 'hit_ok'; target: string; dmg: number; killed: boolean; head: boolean }
  | { type: 'kill'; killer: string; victim: string; killer_name: string; victim_name: string; gun: GunId; head: boolean; respawn_in: number }
  | { type: 'took_health'; medkits: number }
  | { type: 'healed'; hp: number; medkits: number }
  | { type: 'took_weapon'; slot: number; gun: GunId; guns: GunId[] }

export interface FfaStanding { id: string; name: string; kills: number; deaths: number }
export interface FfaRosterEntry { id: string; name: string; seated: boolean; connected: boolean }
export interface FfaFeedItem { key: number; killer: string; victim: string; killerName: string; victimName: string; gun: GunId; head: boolean; at: number }

/** How a round finished: someone reached the kill target, or the clock ran out (most kills wins). */
export type FfaEndedBy = 'kills' | 'time'
export interface FfaResults { round: number; standings: FfaStanding[]; winner: FfaStanding | null; by: FfaEndedBy }

export type FfaPhase = 'idle' | 'connecting' | 'lobby' | 'countdown' | 'live' | 'results'

interface State {
  phase: FfaPhase
  seated: boolean
  round: number
  you: string | null
  max: number
  min: number
  killTarget: number
  /** performance.now() (ms) the countdown ends / the round ends / the join window closes / the next lobby opens. */
  startsAt: number | null
  endsAt: number | null
  joinClosesAt: number | null
  nextAt: number | null
  roster: FfaRosterEntry[]
  results: FfaResults | null
  feed: FfaFeedItem[]
  error: string | null
}

const INIT: State = {
  phase: 'idle', seated: false, round: 0, you: null, max: 10, min: 2, killTarget: 25,
  startsAt: null, endsAt: null, joinClosesAt: null, nextAt: null,
  roster: [], results: null, feed: [], error: null,
}

type Act =
  | { t: 'connecting' }
  | { t: 'phase'; msg: Record<string, unknown> }
  | { t: 'roster'; players: FfaRosterEntry[] }
  | { t: 'results'; results: FfaResults }
  | { t: 'feed'; item: FfaFeedItem }
  | { t: 'error'; message: string }
  | { t: 'reset' }

const at = (secs: unknown): number | null =>
  typeof secs === 'number' ? performance.now() + secs * 1000 : null

function reduce(s: State, a: Act): State {
  switch (a.t) {
    case 'connecting': return { ...INIT, phase: 'connecting' }
    case 'phase': {
      const m = a.msg
      const phase = (m.phase as FfaPhase) ?? s.phase
      return {
        ...s,
        phase,
        error: null,
        seated: typeof m.seated === 'boolean' ? m.seated : s.seated,
        round: typeof m.round === 'number' ? m.round : s.round,
        you: typeof m.you === 'string' ? m.you : s.you,
        max: typeof m.max === 'number' ? m.max : s.max,
        min: typeof m.min === 'number' ? m.min : s.min,
        killTarget: typeof m.kill_target === 'number' ? m.kill_target : s.killTarget,
        startsAt: phase === 'countdown' ? at(m.starts_in) : null,
        endsAt: phase === 'live' ? at(m.ends_in) : null,
        joinClosesAt: phase === 'live' ? at(m.join_closes_in) : null,
        nextAt: phase === 'results' ? at(m.next_in) : null,
        // A new round clears the old feed and results.
        feed: phase === 'live' && s.phase !== 'live' ? [] : s.feed,
        results: phase === 'lobby' || phase === 'countdown' ? null : s.results,
      }
    }
    case 'roster': return { ...s, roster: a.players }
    case 'results': return { ...s, results: a.results }
    case 'feed': return { ...s, feed: [...s.feed.slice(-5), a.item] }
    case 'error': return { ...s, error: a.message }
    case 'reset': return INIT
    default: return s
  }
}

const RETRIES = 6
const RETRY_MS = 1500

/**
 * The live connection to the free-for-all. React state (`state`) is the slow
 * stuff: phase, seat, roster, results, the kill feed. The fast stuff is in refs
 * the game's frame loop reads directly: `world` (the latest snapshot), `spawn`
 * (where you were last dropped) and the event queue (`drainEvents`).
 *
 * A dropped connection retries a few times: the server holds your seat ~20s, so
 * a blip puts you back in the same round with the same score.
 */
export function useFfaSocket(walletAddress: string, devToken?: string) {
  const { session } = useAuthedFetch()
  const [state, dispatch] = useReducer(reduce, INIT)
  const stateRef = useRef(state)
  stateRef.current = state
  const ws = useRef<WebSocket | null>(null)
  const world = useRef<FfaWorld | null>(null)
  const spawn = useRef<FfaSpawn | null>(null)
  const events = useRef<FfaEvent[]>([])
  const names = useRef<Map<string, string>>(new Map())
  const joinArgs = useRef<{ name: string; gun: GunId; sidearm: GunId } | null>(null)
  const intentional = useRef(false)
  const retriesLeft = useRef(RETRIES)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const feedKey = useRef(0)

  const open = useCallback(function openSocket(isRetry: boolean) {
    const args = joinArgs.current
    if (!args || !walletAddress) return
    const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'
    const socket = new WebSocket(`${apiUrl.replace(/^http/, 'ws')}/ws/ffa`)
    ws.current = socket
    intentional.current = false
    if (!isRetry) dispatch({ t: 'connecting' })

    socket.onopen = async () => {
      const token = devToken ?? (await session(walletAddress))?.token ?? ''
      if (socket.readyState !== WebSocket.OPEN) return
      socket.send(JSON.stringify({ type: 'join', wallet: walletAddress, token, name: args.name, gun: args.gun, sidearm: args.sidearm }))
    }

    socket.onmessage = (e) => {
      let m: Record<string, unknown>
      try { m = JSON.parse(e.data as string) } catch { return }
      switch (m.type) {
        case 'world':
          world.current = { ...(m as unknown as Omit<FfaWorld, 'at'>), at: performance.now() / 1000 }
          break
        case 'spawn':
          spawn.current = m as unknown as FfaSpawn
          break
        case 'welcome':
          retriesLeft.current = RETRIES
          dispatch({ t: 'phase', msg: m })
          break
        case 'phase':
          if (m.phase !== 'live') { world.current = null; spawn.current = null; events.current = [] }
          dispatch({ t: 'phase', msg: m })
          break
        case 'roster': {
          const players = (m.players as FfaRosterEntry[]) ?? []
          for (const p of players) names.current.set(p.id, p.name)
          dispatch({ t: 'roster', players })
          break
        }
        case 'results':
          dispatch({ t: 'results', results: {
            round: typeof m.round === 'number' ? m.round : 0,
            standings: (m.standings as FfaStanding[]) ?? [],
            winner: (m.winner as FfaStanding) ?? null,
            by: m.by === 'time' ? 'time' : 'kills',
          } })
          break
        case 'kill':
          events.current.push(m as unknown as FfaEvent)
          dispatch({ t: 'feed', item: {
            key: ++feedKey.current, killer: m.killer as string, victim: m.victim as string,
            killerName: m.killer_name as string, victimName: m.victim_name as string,
            gun: m.gun as GunId, head: !!m.head, at: performance.now(),
          } })
          break
        case 'hurt': case 'hit_ok': case 'took_health': case 'healed': case 'took_weapon':
          events.current.push(m as unknown as FfaEvent)
          break
        case 'error':
          dispatch({ t: 'error', message: String(m.message ?? 'Something went wrong') })
          break
      }
    }

    socket.onclose = () => {
      if (intentional.current) return
      const ph = stateRef.current.phase
      if (ph !== 'idle' && retriesLeft.current > 0) {
        retriesLeft.current -= 1
        retryTimer.current = setTimeout(() => openSocket(true), RETRY_MS)
        return
      }
      dispatch({ t: 'error', message: 'Lost the connection to the match server.' })
      dispatch({ t: 'reset' })
    }
    socket.onerror = () => { /* onclose follows and decides */ }
  }, [walletAddress, session, devToken])

  const join = useCallback((name: string, gun: GunId, sidearm: GunId) => {
    joinArgs.current = { name, gun, sidearm }
    retriesLeft.current = RETRIES
    open(false)
  }, [open])

  const send = (msg: Record<string, unknown>) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg))
  }
  const sendState = useCallback((s: { x: number; y: number; z: number; dx: number; dy: number; dz: number; crouch: number; feet: number; firing: boolean; slot: number }) => {
    send({ type: 'state', ...s })
  }, [])
  const sendHit = useCallback((h: { target: string; part: string; pellets: number; slot: number }) => send({ type: 'hit', ...h }), [])
  const takeHealth = useCallback((id: number) => send({ type: 'take_health', id }), [])
  const takeWeapon = useCallback((id: number, slot: number) => send({ type: 'take_weapon', id, slot }), [])
  const applyMedkit = useCallback(() => send({ type: 'use_medkit' }), [])
  /** The loading screen has lifted: the server starts the spawn shield from now (until then you can't be hurt). */
  const markReady = useCallback(() => send({ type: 'ready' }), [])
  const drainEvents = useCallback((): FfaEvent[] => {
    if (!events.current.length) return []
    const out = events.current
    events.current = []
    return out
  }, [])

  const leave = useCallback(() => {
    intentional.current = true
    if (retryTimer.current) clearTimeout(retryTimer.current)
    send({ type: 'leave' })
    ws.current?.close()
    ws.current = null
    world.current = null
    spawn.current = null
    events.current = []
    joinArgs.current = null
    dispatch({ t: 'reset' })
  }, [])

  useEffect(() => () => {
    intentional.current = true
    if (retryTimer.current) clearTimeout(retryTimer.current)
    ws.current?.close()
  }, [])

  return { state, join, leave, world, spawn, names, drainEvents, sendState, sendHit, takeHealth, takeWeapon, applyMedkit, markReady }
}

export type FfaSocket = ReturnType<typeof useFfaSocket>
