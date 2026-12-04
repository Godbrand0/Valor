'use client'

import { AnimatePresence, motion } from 'framer-motion'
import { Medal, Users } from 'lucide-react'
import { useReferralLeaderboard } from '@/hooks/useReferralCampaign'

interface Props { currentWallet: string | undefined }

const MEDAL_COLOR = ['#FFD700', '#C0C0C0', '#CD7F32']
const short = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`

/**
 * A standing referral board — every verified referral ever recorded, always
 * live. Unlike the old campaign board this is never tied to a start/end
 * window, so there's always somewhere to see who's referring, campaign or not.
 */
export default function ReferralLeaderboardTable({ currentWallet }: Props) {
  const { data, isLoading } = useReferralLeaderboard()
  const entries = data?.leaderboard ?? []
  const me = currentWallet?.toLowerCase()
  const myEntry = me ? entries.find(e => e.wallet_address.toLowerCase() === me) : undefined

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-14 rounded-xl animate-pulse" style={{ background: 'rgba(18,18,26,0.6)' }} />
        ))}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {myEntry && (
        <div className="p-3 rounded-xl text-sm font-black text-amber-400 text-center"
          style={{ background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.25)' }}>
          Your position: #{myEntry.rank} · {myEntry.referral_count} referral{myEntry.referral_count === 1 ? '' : 's'}
        </div>
      )}

      {entries.length === 0 ? (
        <p className="text-slate-500 text-sm text-center py-6">No referrals recorded yet — be the first to recruit.</p>
      ) : (
        <AnimatePresence initial={false}>
          {entries.map((e) => {
            const isMe = !!me && e.wallet_address.toLowerCase() === me
            const name = e.character_name || e.username || short(e.wallet_address)
            return (
              <motion.div key={e.wallet_address} layout
                initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}
                className="flex items-center gap-3 px-4 py-3 rounded-xl border"
                style={{
                  background: isMe ? 'rgba(234,179,8,0.08)' : 'rgba(8,8,14,0.85)',
                  borderColor: isMe ? 'rgba(234,179,8,0.4)' : 'rgba(42,42,58,0.7)',
                }}
              >
                <div className="w-8 text-center shrink-0">
                  {e.rank <= 3
                    ? <Medal size={18} className="inline" color={MEDAL_COLOR[e.rank - 1]} />
                    : <span className="font-black text-slate-600 text-xs">#{e.rank}</span>}
                </div>

                <Users size={14} className="text-slate-600 shrink-0" />

                <div className="flex-1 min-w-0">
                  <p className="font-black text-white text-sm truncate">
                    {name}
                    {isMe && <span className="ml-1.5 text-[10px] text-amber-400">YOU</span>}
                  </p>
                </div>

                <div className="text-right shrink-0">
                  <p className="font-display font-black text-white text-sm">{e.referral_count}</p>
                  <p className="text-[9px] text-slate-600 uppercase">referrals</p>
                </div>
              </motion.div>
            )
          })}
        </AnimatePresence>
      )}
    </div>
  )
}
