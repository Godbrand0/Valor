'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { motion } from 'framer-motion'
import { ArrowLeft, Crosshair, Crown, Flame, HeartPulse, Package, Skull, Trophy, Users } from 'lucide-react'
import { useResolvedAuth } from '@/hooks/useResolvedAuth'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { useFfaStatus, mmss, type FfaResultRow, type FfaTableRow } from '@/hooks/useFfaStatus'
import { GUN_CATALOG, type GunId } from '@/engine/combat/GunStats'
import { ShotBackdrop } from '@/components/game/ShotBackdrop'
import { SHOTS } from '@/lib/loadingShots'

const HEADER_SHOTS = [SHOTS.town, SHOTS.port, SHOTS.crossroads, SHOTS.farm]

const gunName = (id: string) => GUN_CATALOG[id as GunId]?.name ?? id
const kd = (k: number, d: number) => (d === 0 ? k.toFixed(1) : (k / d).toFixed(2))

/**
 * WATCH — the round from the outside. Anyone can open it, joined or not: the
 * clock, the race to the kill target, every player's line (kills, deaths, K/D,
 * headshots, streaks, damage, the gun in hand, whether they're up or waiting to
 * drop again) and the kill feed. Between rounds it shows the last result.
 */
export default function FfaLivePage() {
  const router = useRouter()
  const { status: auth, address } = useResolvedAuth()
  const player = usePlayerStore((s) => s.player)
  const signedIn = auth === 'ready' && !!address && !!player
  const me = address?.toLowerCase() ?? null
  const { data, error, isLoading } = useFfaStatus(2_000)
  const [, tick] = useState(0)
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(id) }, [])
  const left = (secs?: number) => (data && secs != null ? Math.max(0, secs - (performance.now() - data.fetchedAt) / 1000) : null)

  const target = data?.kill_target ?? 25
  const phase = data?.phase
  const results = phase === 'results' ? data?.last_results ?? null : null
  const table: FfaTableRow[] = data?.table ?? []
  const showResults = !!results
  // Between rounds the server's counter still names the last one.
  const roundNo = data ? (phase === 'live' || phase === 'results' ? data.round : data.round + 1) : 0
  const leader = table[0]

  let badge = { text: 'Lobby', color: '#10b981' }
  let clockLabel = ''
  let clockValue = ''
  if (phase === 'live') { badge = { text: 'Live', color: '#ef4444' }; clockLabel = 'Time left'; clockValue = mmss(left(data?.ends_in) ?? 0) }
  else if (phase === 'countdown') { badge = { text: 'Starting', color: '#eab308' }; clockLabel = 'Starts in'; clockValue = mmss(left(data?.starts_in) ?? 0) }
  else if (phase === 'results') { badge = { text: 'Finished', color: '#94a3b8' }; clockLabel = 'Next lobby'; clockValue = mmss(left(data?.next_in) ?? 0) }
  else if (data) { clockLabel = 'Needs'; clockValue = `${Math.max(0, data.min - data.seated)} more` }

  const joinLabel = !data ? 'Join' : data.joinable_now ? (phase === 'live' ? 'Drop in now' : 'Join this round') : 'Join the next round'

  return (
    <div className="container mx-auto px-4 max-w-4xl py-6 md:py-10 pb-24 flex flex-col gap-5">
      <Link href="/multiplayer" className="flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-white w-fit">
        <ArrowLeft size={14} /> Multiplayer
      </Link>

      {/* Header: which round, its state, the clock — over the map itself. */}
      <div className="relative overflow-hidden rounded-2xl border px-5 py-6 sm:px-6 sm:py-8 flex items-end justify-between gap-3 flex-wrap" style={{ borderColor: 'rgba(234,179,8,0.25)' }}>
        <ShotBackdrop shots={HEADER_SHOTS} blur={5} dim={0.6} />
        <div className="relative">
          <div className="flex items-center gap-2">
            <h1 className="font-display font-black text-3xl text-white">{data ? `Round ${roundNo}` : 'Free-for-all'}</h1>
            {data && (
              <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider flex items-center gap-1" style={{ background: `${badge.color}22`, color: badge.color }}>
                {phase === 'live' && <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: badge.color }} />}
                {badge.text}
              </span>
            )}
          </div>
          <p className="text-slate-300 text-sm mt-1">Open map · free-for-all · first to {target} kills wins</p>
        </div>
        {clockValue && (
          <div className="relative text-right">
            <div className="font-display font-black text-3xl text-white tabular-nums">{clockValue}</div>
            <div className="text-[10px] uppercase tracking-wider text-slate-300">{clockLabel}</div>
          </div>
        )}
      </div>

      {isLoading && <p className="text-slate-500 text-sm">Checking the match server…</p>}
      {error && <p className="text-slate-500 text-sm">{error instanceof Error && error.message === 'unavailable' ? 'Multiplayer is coming to this server soon.' : 'Could not reach the match server. Retrying…'}</p>}

      {data && (
        <>
          {/* Numbers at a glance. */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Tile icon={Users} label="Players" value={`${data.seated}/${data.max}`} sub={data.queued > 0 ? `${data.queued} queued` : undefined} />
            <Tile icon={Skull} label="Kills so far" value={String(data.total_kills ?? 0)} />
            <Tile icon={HeartPulse} label="Medkits on map" value={phase === 'live' ? String(data.health_packs ?? 0) : '–'} />
            <Tile icon={Package} label="Guns on floor" value={phase === 'live' ? String(data.guns_down ?? 0) : '–'} />
          </div>

          {/* The finish, while the results are up. */}
          {showResults && results && (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="rounded-2xl border p-5 flex items-center gap-4"
              style={{ background: 'rgba(234,179,8,0.06)', borderColor: 'rgba(234,179,8,0.35)' }}>
              <Crown size={32} className="text-amber-400 shrink-0" strokeWidth={1.5} />
              <div>
                <p className="font-display font-black text-xl text-white">{results.winner ? `${results.winner.name} wins round ${results.round}` : `Round ${results.round} ended in a draw`}</p>
                <p className="text-slate-400 text-sm">
                  {results.winner ? (results.by === 'time' ? `Most kills when time ran out (${results.winner.kills ?? 0}).` : `First to ${target} kills.`) : 'Nobody scored before time ran out.'}
                </p>
              </div>
            </motion.div>
          )}

          {/* The race to the kill target: the top three. */}
          {phase === 'live' && leader && leader.kills > 0 && (
            <Card title="Race to win" icon={Trophy}>
              <div className="flex flex-col gap-2.5">
                {table.slice(0, 3).map((r, i) => (
                  <div key={r.id} className="flex items-center gap-3 text-sm">
                    <span className="w-24 sm:w-32 truncate font-bold" style={{ color: i === 0 ? '#eab308' : r.id === me ? '#fbbf24' : '#e2e8f0' }}>{r.name}</span>
                    <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,0.06)' }}>
                      <motion.div className="h-full rounded-full" initial={false} animate={{ width: `${Math.min(100, (r.kills / target) * 100)}%` }}
                        style={{ background: i === 0 ? '#eab308' : '#64748b' }} />
                    </div>
                    <span className="w-12 text-right tabular-nums text-slate-300">{r.kills}/{target}</span>
                  </div>
                ))}
              </div>
              {target - leader.kills <= 5 && (
                <p className="mt-3 text-xs font-bold text-red-400">{leader.name} needs {target - leader.kills} more to win.</p>
              )}
            </Card>
          )}

          <div className="grid lg:grid-cols-[1fr_280px] gap-5 items-start">
            {/* The board. */}
            <Card title={showResults ? 'Final standings' : phase === 'live' ? 'Leaderboard' : 'In the next round'} icon={Crosshair}>
              {showResults && results ? (
                <ResultTable rows={results.standings} me={me} />
              ) : table.length === 0 ? (
                <p className="text-slate-500 text-sm">{phase === 'lobby' ? `Nobody is in yet. The countdown starts at ${data.min} players.` : 'Nobody here yet.'}</p>
              ) : (
                <LiveTable rows={table} me={me} live={phase === 'live'} target={target} />
              )}
            </Card>

            {/* Kill feed. */}
            <Card title="Kill feed" icon={Skull}>
              {(data.feed ?? []).length === 0 ? (
                <p className="text-slate-500 text-sm">{phase === 'live' ? 'No kills yet.' : 'Kills show up here during a round.'}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {(data.feed ?? []).map((f, i) => (
                    <li key={`${f.ago}-${f.killer}-${f.victim}-${i}`} className="text-xs leading-snug">
                      <span className="font-bold text-white">{f.killer}</span>
                      <span className="text-slate-500"> took down </span>
                      <span className="font-bold text-red-300">{f.victim}</span>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {gunName(f.gun)}{f.head && <span className="text-amber-400 font-bold"> · HEADSHOT</span>} · {f.ago < 5 ? 'just now' : f.ago < 60 ? `${f.ago}s ago` : `${Math.floor(f.ago / 60)}m ago`}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <button
            disabled={!signedIn}
            onClick={() => router.push('/ffa')}
            className="w-full py-3 rounded-xl font-black uppercase tracking-[0.15em] text-sm transition-all disabled:opacity-40"
            style={{ background: '#eab308', color: '#0a0a0a' }}>
            {signedIn ? joinLabel : 'Sign in to play'}
          </button>
        </>
      )}
    </div>
  )
}

function Card({ title, icon: Icon, children }: { title: string; icon: typeof Crosshair; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border p-5" style={{ background: 'rgba(8,8,14,0.9)', borderColor: 'rgba(148,163,184,0.15)' }}>
      <div className="flex items-center gap-2 text-slate-300 mb-3">
        <Icon size={15} className="text-amber-400" />
        <span className="text-xs font-black tracking-[0.2em] uppercase">{title}</span>
      </div>
      {children}
    </div>
  )
}

function Tile({ icon: Icon, label, value, sub }: { icon: typeof Crosshair; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border px-4 py-3" style={{ background: 'rgba(8,8,14,0.85)', borderColor: 'rgba(148,163,184,0.12)' }}>
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-slate-500"><Icon size={12} /> {label}</div>
      <div className="text-white font-black text-xl mt-0.5 tabular-nums">{value}</div>
      {sub && <div className="text-[10px] text-slate-500">{sub}</div>}
    </div>
  )
}

/** Everyone in the live round. K/D, headshots and damage hide on narrow screens. */
function LiveTable({ rows, me, live, target }: { rows: FfaTableRow[]; me: string | null; live: boolean; target: number }) {
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-[10px] uppercase tracking-wider text-slate-500">
            <th className="text-left font-bold pb-2 px-1 w-6">#</th>
            <th className="text-left font-bold pb-2 px-1">Player</th>
            <th className="text-right font-bold pb-2 px-1">K</th>
            <th className="text-right font-bold pb-2 px-1">D</th>
            <th className="text-right font-bold pb-2 px-1 hidden sm:table-cell">K/D</th>
            <th className="text-right font-bold pb-2 px-1 hidden sm:table-cell">HS</th>
            <th className="text-right font-bold pb-2 px-1 hidden md:table-cell">Best run</th>
            <th className="text-right font-bold pb-2 px-1 hidden md:table-cell">Damage</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const mine = r.id === me
            return (
              <tr key={r.id} className="border-t" style={{ borderColor: 'rgba(148,163,184,0.08)' }}>
                <td className="py-2 px-1 font-bold" style={{ color: i === 0 && r.kills > 0 ? '#eab308' : '#64748b' }}>{i + 1}</td>
                <td className="py-2 px-1">
                  <div className="flex items-center gap-2">
                    {live && <span className="w-2 h-2 rounded-full shrink-0" title={r.alive ? 'In the fight' : 'Down'} style={{ background: !r.connected ? '#64748b' : r.alive ? '#10b981' : '#ef4444' }} />}
                    <span className={`truncate max-w-[9rem] sm:max-w-[14rem] font-bold ${mine ? 'text-amber-400' : 'text-white'}`}>{r.name}{mine ? ' (you)' : ''}</span>
                    {live && r.streak >= 3 && <span className="flex items-center text-[10px] font-black text-orange-400"><Flame size={11} />{r.streak}</span>}
                  </div>
                  {live && (
                    <div className="text-[10px] text-slate-500 mt-0.5 pl-4 truncate">
                      {!r.connected ? 'Reconnecting…' : r.alive ? `${gunName(r.gun)}${r.zone ? ` · ${r.zone.toLowerCase()}` : ''}` : `Down · back in ${Math.max(0, Math.ceil(r.respawn_in ?? 0))}s`}
                      {target - r.kills <= 5 && r.kills > 0 && <span className="text-red-400 font-bold"> · {target - r.kills} to win</span>}
                    </div>
                  )}
                </td>
                <td className="py-2 px-1 text-right font-black text-white tabular-nums">{r.kills}</td>
                <td className="py-2 px-1 text-right text-slate-400 tabular-nums">{r.deaths}</td>
                <td className="py-2 px-1 text-right text-slate-400 tabular-nums hidden sm:table-cell">{kd(r.kills, r.deaths)}</td>
                <td className="py-2 px-1 text-right text-slate-400 tabular-nums hidden sm:table-cell">{r.headshots}</td>
                <td className="py-2 px-1 text-right text-slate-400 tabular-nums hidden md:table-cell">{r.best_streak}</td>
                <td className="py-2 px-1 text-right text-slate-400 tabular-nums hidden md:table-cell">{r.damage}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** A finished round's table. */
function ResultTable({ rows, me }: { rows: FfaResultRow[]; me: string | null }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider text-slate-500">
          <th className="text-left font-bold pb-2 px-1 w-6">#</th>
          <th className="text-left font-bold pb-2 px-1">Player</th>
          <th className="text-right font-bold pb-2 px-1">K</th>
          <th className="text-right font-bold pb-2 px-1">D</th>
          <th className="text-right font-bold pb-2 px-1 hidden sm:table-cell">K/D</th>
          <th className="text-right font-bold pb-2 px-1 hidden sm:table-cell">HS</th>
          <th className="text-right font-bold pb-2 px-1 hidden md:table-cell">Damage</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.id} className="border-t" style={{ borderColor: 'rgba(148,163,184,0.08)' }}>
            <td className="py-2 px-1 font-bold" style={{ color: i === 0 ? '#eab308' : '#64748b' }}>{i + 1}</td>
            <td className={`py-2 px-1 font-bold truncate max-w-[10rem] ${r.id === me ? 'text-amber-400' : 'text-white'}`}>{r.name}{r.id === me ? ' (you)' : ''}</td>
            <td className="py-2 px-1 text-right font-black text-white tabular-nums">{r.kills}</td>
            <td className="py-2 px-1 text-right text-slate-400 tabular-nums">{r.deaths}</td>
            <td className="py-2 px-1 text-right text-slate-400 tabular-nums hidden sm:table-cell">{kd(r.kills, r.deaths)}</td>
            <td className="py-2 px-1 text-right text-slate-400 tabular-nums hidden sm:table-cell">{r.headshots ?? '–'}</td>
            <td className="py-2 px-1 text-right text-slate-400 tabular-nums hidden md:table-cell">{r.damage ?? '–'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
