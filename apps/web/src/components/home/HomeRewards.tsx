'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { Gift } from 'lucide-react'
import { useWeaponDrop } from '@/hooks/useMarketplace'
import DailyClaimButton from '@/components/player-card/DailyClaimButton'
import { GunIcon, gunIdFromItemId } from '@/components/marketplace/GunIcons'

/** "2d 4h", "5h 12m", "9m". */
function shortLeft(ms: number): string {
  if (ms <= 0) return 'now'
  const m = Math.floor(ms / 60_000)
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${mm}m` : `${mm}m`
}

/** The week's featured weapon: live → into the Armoury; upcoming → when it lands. */
function WeeklyDropPill() {
  const { data } = useWeaponDrop()
  const drop = data?.drop
  const item = data?.item
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  if (!drop || !item || drop.ended) return null

  const live = drop.active
  const left = new Date(live ? drop.ends_at : drop.starts_at).getTime() - now
  const gunId = gunIdFromItemId(item.id)
  const c = live ? '#eab308' : '#64748b'

  return (
    <Link href="/marketplace"
      className="flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wider backdrop-blur-md transition-colors"
      style={live
        ? { background: 'rgba(234,179,8,0.14)', border: '1px solid rgba(234,179,8,0.6)', color: '#facc15', boxShadow: '0 0 18px rgba(234,179,8,0.22)' }
        : { background: 'rgba(4,3,12,0.7)', border: '1px solid rgba(255,255,255,0.1)', color: c }}>
      <span className="w-6 h-6 rounded-md flex items-center justify-center shrink-0" style={{ background: `${c}22`, color: c }}>
        {gunId ? <GunIcon gunId={gunId} size={18} color={c} /> : <Gift size={14} />}
      </span>
      {live ? (
        <>
          <span>Weekly drop</span>
          <span className="text-white/90 normal-case tracking-normal font-black truncate max-w-[9rem]">{item.name}</span>
          <span className="text-[10px] font-semibold normal-case tracking-normal opacity-80">· {shortLeft(left)} left</span>
          <span className="relative flex w-2 h-2 ml-0.5"><span className="absolute inset-0 rounded-full animate-ping" style={{ background: c }} /><span className="relative w-2 h-2 rounded-full" style={{ background: c }} /></span>
        </>
      ) : (
        <span>Next weekly drop in {shortLeft(left)}</span>
      )}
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
