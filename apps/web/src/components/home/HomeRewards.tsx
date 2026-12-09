'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { Gift } from 'lucide-react'
import { useWeaponDrop } from '@/hooks/useMarketplace'
import DailyClaimButton from '@/components/player-card/DailyClaimButton'
import { GunIcon, gunIdFromItemId } from '@/components/marketplace/GunIcons'
import { usePlayerStore } from '@/stores/usePlayerStore'

/** "2d 4h", "5h 12m", "9m". */
function shortLeft(ms: number): string {
  if (ms <= 0) return 'now'
  const m = Math.floor(ms / 60_000)
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${mm}m` : `${mm}m`
}

/**
 * The week's drop, in whatever stage it's in:
 *   teaser   → a blacked-out silhouette, "Drop reveals in 18h"
 *   live     → gold: the gun, its name, units left, time left
 *   last day → red, "Last day", for anyone who hasn't bought it
 *   between  → dim "Next drop in 3d" (no silhouette yet: the reveal is the event)
 */
function WeeklyDropPill() {
  const { data } = useWeaponDrop()
  const drop = data?.drop
  const item = data?.item
  const inventory = usePlayerStore((s) => s.inventory)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  if (!drop || !item || drop.ended) return null

  const live = drop.active
  const teaser = !!drop.teaser
  const owned = inventory.some((i) => i.item_id === item.id)
  const soldOut = item.total_supply != null && (item.remaining_supply ?? 0) <= 0
  const lastCall = live && !!drop.last_call && !owned && !soldOut
  const left = new Date(live ? drop.ends_at : drop.starts_at).getTime() - now
  const gunId = gunIdFromItemId(item.id)
  const c = lastCall ? '#f87171' : live ? '#eab308' : teaser ? '#cbd5e1' : '#64748b'
  const base = 'flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wider backdrop-blur-md transition-colors'
  const dot = (
    <span className="relative flex w-2 h-2 ml-0.5"><span className="absolute inset-0 rounded-full animate-ping" style={{ background: c }} /><span className="relative w-2 h-2 rounded-full" style={{ background: c }} /></span>
  )
  const icon = (
    <span className="w-6 h-6 rounded-md flex items-center justify-center shrink-0" style={{ background: `${c}22`, color: c }}>
      {gunId && (live || teaser)
        // Teased: the real gun's outline, blacked out. Before that: a plain gift.
        ? <span style={teaser ? { filter: 'brightness(0) drop-shadow(0 0 3px rgba(226,232,240,0.9))' } : undefined}><GunIcon gunId={gunId} size={18} color={c} /></span>
        : <Gift size={14} />}
    </span>
  )

  if (live) {
    return (
      <Link href="/marketplace" className={base}
        style={{ background: `${c}24`, border: `1px solid ${c}99`, color: lastCall ? '#fca5a5' : '#facc15', boxShadow: `0 0 18px ${c}38` }}>
        {icon}
        <span>{lastCall ? 'Last day' : drop.exclusive ? 'Drop live' : 'Weekly drop'}</span>
        <span className="text-white/90 normal-case tracking-normal font-black truncate max-w-[9rem]">{item.name}</span>
        <span className="text-[10px] font-semibold normal-case tracking-normal opacity-80">
          · {soldOut ? 'sold out' : owned ? 'owned' : `${item.remaining_supply != null ? `${item.remaining_supply} left · ` : ''}${shortLeft(left)}`}
        </span>
        {!soldOut && !owned && dot}
      </Link>
    )
  }
  return (
    <Link href="/marketplace" className={base}
      style={{ background: 'rgba(4,3,12,0.7)', border: `1px solid ${teaser ? 'rgba(203,213,225,0.35)' : 'rgba(255,255,255,0.1)'}`, color: c }}>
      {icon}
      <span>{teaser ? `Drop reveals in ${shortLeft(left)}` : `Next drop in ${shortLeft(left)}`}</span>
      {teaser && dot}
    </Link>
  )
}

/**
 * The home page's rewards dock: what's waiting for you right now — the weekly
 * weapon drop and today's G$ claim. Sits over the top-left of the portrait.
 */
export default function HomeRewards({ walletAddress }: { walletAddress: `0x${string}` | undefined }) {
  return (
    <motion.div
      className="absolute top-3 left-3 right-3 z-10 flex flex-col items-start gap-2"
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.45, delay: 0.35 }}
    >
      <WeeklyDropPill />
      {walletAddress && <DailyClaimButton walletAddress={walletAddress} variant="pill" />}
    </motion.div>
  )
}
