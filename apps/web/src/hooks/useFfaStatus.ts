'use client'

import { useQuery } from '@tanstack/react-query'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'

export interface FfaResultRow {
  id: string
  name: string
  kills: number
  deaths: number
  headshots?: number
  best_streak?: number
  damage?: number
}

/** One player on the spectator board, as they are right now. */
export interface FfaTableRow extends FfaResultRow {
  headshots: number
  streak: number
  best_streak: number
  damage: number
  alive: boolean
  connected: boolean
  gun: string
  /** Where they last dropped in ('' outside a live round). */
  zone: string
  respawn_in: number | null
}

export interface FfaFeedRow { killer: string; victim: string; gun: string; head: boolean; ago: number }

/** `GET /ffa/status` (apps/api/src/services/ffa_server.rs → status). */
export interface FfaStatus {
  phase: 'lobby' | 'countdown' | 'live' | 'results'
  round: number
  seated: number
  queued: number
  max: number
  min: number
  joinable_now: boolean
  kill_target: number
  round_secs: number
  join_window_secs: number
  starts_in?: number
  ends_in?: number
  join_closes_in?: number
  next_in?: number
  leaders: { id: string; name: string; kills: number; deaths: number }[]
  players: { name: string; kills: number }[]
  /** The spectator board (older servers leave these out). */
  table?: FfaTableRow[]
  feed?: FfaFeedRow[]
  total_kills?: number
  health_packs?: number
  guns_down?: number
  last_results: { round: number; standings: FfaResultRow[]; winner: { id?: string; name: string; kills?: number } | null; by?: 'kills' | 'time' } | null
}

/** The public round status, polled. `fetchedAt` lets callers count clocks down between polls. */
export function useFfaStatus(everyMs = 3_000) {
  return useQuery({
    queryKey: ['ffa-status', everyMs],
    queryFn: async (): Promise<FfaStatus & { fetchedAt: number }> => {
      const res = await fetch(`${API}/ffa/status`)
      if (!res.ok) throw new Error(res.status === 404 ? 'unavailable' : 'Could not reach the match server')
      return { ...(await res.json()), fetchedAt: performance.now() }
    },
    refetchInterval: everyMs,
    staleTime: everyMs / 2,
    retry: 1,
  })
}

export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.max(0, Math.floor(s % 60))).padStart(2, '0')}`
