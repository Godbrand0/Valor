'use client'

import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X } from 'lucide-react'
import type { Item } from '@/types'
import type { WeaponDrop } from '@/hooks/useMarketplace'
import { formatCountdown, formatGDollarNumber } from '@/utils/format'
import { usePurchaseItem } from '@/hooks/useMarketplace'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { gunIdFromItemId } from './GunIcons'
import { ItemArt } from './ItemArt'
import { gunDps, GUN_CATALOG } from '@/engine/combat/GunStats'

// One hero slot for the week's featured weapon, not one per legendary (see the
// comment in MarketplaceGrid.tsx on why per-item banners were removed). The
// countdown comes from the DROP's own window, not the item's `sale_ends_at` —
// those are independent: a drop can end its spotlight while the item stays in
// the shop, or vice versa.
function isUserRejection(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase()
  return msg.includes('rejected') || msg.includes('denied') || msg.includes('user cancel') || msg.includes('user declin')
}

interface Props {
  item: Item
  drop: WeaponDrop
  walletAddress: string | undefined
}

export default function WeaponDropBanner({ item, drop, walletAddress }: Props) {
  const { purchase, pendingItemId } = usePurchaseItem(walletAddress)
  const inventory = usePlayerStore((s) => s.inventory)
  // A teased drop counts down to its REVEAL; a live one to when it's vaulted.
  const teaser = !!drop.teaser
  const endsAt = new Date(teaser ? drop.starts_at : drop.ends_at).getTime()
  const [timeLeft, setTimeLeft] = useState(Math.max(0, endsAt - Date.now()))
  const [showConfirm, setShowConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const alreadyOwned = inventory.some((i) => i.item_id === item.id)
  const isLimited = item.total_supply !== null && item.total_supply !== undefined
  const isSoldOut = isLimited && (item.remaining_supply ?? 0) <= 0
  const isPending = pendingItemId === item.id
  const isOver = timeLeft <= 0

  useEffect(() => {
    const interval = setInterval(() => setTimeLeft(Math.max(0, endsAt - Date.now())), 1000)
    return () => clearInterval(interval)
  }, [endsAt])

  async function handleConfirm() {
    setError(null)
    try {
      await purchase(item)
      setShowConfirm(false)
    } catch (err) {
      if (isUserRejection(err)) {
        setShowConfirm(false)
      } else if (err instanceof Error && err.message === 'Insufficient G$ balance') {
        setError('You don\'t have enough G$ to buy this item.')
      } else {
        setError('Purchase could not be completed. Please try again.')
        console.error('[Purchase]', err)
      }
    }
  }

  // ── Teaser: a silhouette and a countdown. No name, no stats, nothing to buy. ──
  if (teaser) {
    return (
      <motion.div
        className="relative overflow-hidden rounded-2xl border-2 bg-valor-surface"
        style={{ borderColor: 'rgba(148,163,184,0.35)', boxShadow: '0 0 32px rgba(148,163,184,0.08)' }}
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <div className="relative z-10 p-6 flex flex-col sm:flex-row gap-6 items-center">
          <div className="w-44 h-28 rounded-2xl border-2 border-slate-600/40 flex items-center justify-center shrink-0 px-2"
            style={{ background: 'radial-gradient(ellipse at 50% 45%, rgba(148,163,184,0.18) 0%, transparent 70%)' }}>
            {/* The real art, blacked out: the shape is the tease. */}
            <div style={{ filter: 'brightness(0) drop-shadow(0 0 10px rgba(226,232,240,0.55))' }}>
              <ItemArt item={item} color="#94a3b8" size="banner" />
            </div>
          </div>
          <div className="flex-1 min-w-0 flex flex-col gap-2 text-center sm:text-left">
            <span className="self-center sm:self-start text-xs font-bold px-2.5 py-1 rounded-full bg-slate-500/15 text-slate-300 border border-slate-500/40 tracking-widest">
              CLASSIFIED{drop.edition ? ` · DROP #${drop.edition}` : ''}
            </span>
            <p className="font-display font-bold text-white text-xl">Something is dropping</p>
            <p className="text-slate-400 text-sm">
              A limited-time weapon{item.total_supply ? `, ${item.total_supply} units` : ''} — only buyable
              in this window, vaulted until the next one.
            </p>
          </div>
          <div className="text-center shrink-0">
            <p className="text-xs text-slate-500 mb-1">Revealed in</p>
            <p className="font-mono font-bold text-slate-200 text-lg">{formatCountdown(timeLeft)}</p>
          </div>
        </div>
      </motion.div>
    )
  }

  const exclusive = !!drop.exclusive
  const lastCall = !!drop.last_call && !isSoldOut && !alreadyOwned
  const accent = lastCall ? '#f87171' : '#eab308'
  const pctLeft = isLimited && item.total_supply ? Math.max(0, Math.min(100, ((item.remaining_supply ?? 0) / item.total_supply) * 100)) : 0

  return (
    <>
      <motion.div
        className="relative overflow-hidden rounded-2xl border-2 border-valor-gold/60 bg-valor-surface"
        style={{ boxShadow: `0 0 32px ${accent}1f`, borderColor: `${accent}99` }}
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <div className="h-1 w-full bg-linear-to-r from-valor-gold/40 via-valor-gold to-valor-gold/40" />
        <div className="absolute inset-0 pointer-events-none bg-linear-to-br from-valor-gold/5 to-transparent" />

        <div className="relative z-10 p-6 flex flex-col sm:flex-row gap-6 items-center">
          <div
            className="w-44 h-28 rounded-2xl border-2 border-valor-gold/40 flex items-center justify-center shrink-0 px-2"
            style={{ background: 'radial-gradient(ellipse at 50% 40%, rgba(234,179,8,0.16) 0%, rgba(234,179,8,0.04) 60%, transparent 100%)' }}
          >
            <ItemArt item={item} color="#eab308" size="banner" />
          </div>

          <div className="flex-1 min-w-0 flex flex-col gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-valor-gold/20 text-valor-gold border border-valor-gold/40">
                {exclusive ? `EXCLUSIVE DROP${drop.edition ? ` #${drop.edition}` : ''}` : 'WEAPON OF THE WEEK'}
              </span>
              {lastCall && (
                <span className="text-xs font-black px-2.5 py-1 rounded-full bg-red-500/15 text-red-400 border border-red-500/40 animate-pulse">
                  LAST DAY
                </span>
              )}
              {isLimited && (
                <span className="text-xs font-bold text-orange-400">
                  {isSoldOut ? 'SOLD OUT' : `${item.remaining_supply} / ${item.total_supply} left`}
                </span>
              )}
            </div>
            {/* What's left of the run: the reason to buy now. */}
            {isLimited && !isSoldOut && (
              <div className="h-1.5 rounded-full overflow-hidden bg-white/5 max-w-sm">
                <div className="h-full rounded-full" style={{ width: `${pctLeft}%`, background: `linear-gradient(90deg, ${accent}99, ${accent})` }} />
              </div>
            )}

            <div>
              <p className="font-display font-bold text-white text-xl">{item.name}</p>
              <p className="text-slate-400 text-sm mt-1">{item.description}</p>
            </div>

            <div className="flex items-center gap-4 flex-wrap">
              <span className="font-bold text-valor-gold text-lg">
                {formatGDollarNumber(item.price_g)} G$
              </span>
            </div>
            {(() => {
              const gid = gunIdFromItemId(item.id)
              if (gid) {
                const gun = GUN_CATALOG[gid]
                return (
                  <div className="flex gap-3 flex-wrap text-[11px]">
                    <span className="text-slate-400"><span className="font-black text-white">{gun.damage}</span> DMG</span>
                    <span className="text-slate-400"><span className="font-black text-white">{gun.fireRate}</span> RPM</span>
                    <span className="text-slate-400"><span className="font-black text-white">{Math.round(gun.accuracy * 100)}%</span> ACC</span>
                    <span className="text-slate-400"><span className="font-black text-white">{gun.magazine}</span> MAG</span>
                    <span className="text-slate-400"><span className="font-black text-white">{Math.round(gun.critChance * 100)}%</span> CRIT</span>
                    <span className="text-slate-400"><span className="font-black text-valor-gold">{Math.round(gunDps(gun))}</span> DPS</span>
                  </div>
                )
              }
              return null
            })()}
          </div>

          <div className="flex flex-col gap-3 items-center shrink-0">
            {!isSoldOut && timeLeft > 0 && (
              <div className="text-center">
                <p className="text-xs text-slate-500 mb-1">{exclusive ? 'Vaulted in' : 'Ends in'}</p>
                <p className="font-mono font-bold text-lg" style={{ color: accent }}>
                  {formatCountdown(timeLeft)}
                </p>
              </div>
            )}

            {alreadyOwned ? (
              <div className="px-6 py-2.5 text-sm font-bold text-green-400 bg-green-500/10 rounded-xl border border-green-500/20">
                ✓ You own this
              </div>
            ) : isOver || isSoldOut ? (
              <div className="px-6 py-2.5 text-sm font-bold text-slate-500 bg-valor-surface-2 rounded-xl border border-valor-border">
                {isOver ? 'Drop Ended' : 'Sold Out'}
              </div>
            ) : (
              <motion.button
                onClick={() => { setError(null); setShowConfirm(true) }}
                disabled={!walletAddress}
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.97 }}
                className="px-8 py-2.5 bg-valor-gold text-black font-bold rounded-xl hover:bg-valor-gold-light disabled:opacity-50 transition-colors text-sm"
              >
                Buy Now
              </motion.button>
            )}
          </div>
        </div>
      </motion.div>

      <AnimatePresence>
        {showConfirm && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.7)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={(e) => { if (e.target === e.currentTarget && !isPending) setShowConfirm(false) }}
          >
            <motion.div
              className="w-full max-w-xs rounded-2xl border flex flex-col gap-5 p-6"
              style={{ background: '#12121a', borderColor: '#2a2a3a' }}
              initial={{ opacity: 0, scale: 0.93, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              transition={{ type: 'spring', damping: 22, stiffness: 300 }}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-display font-black text-white text-xl leading-tight">
                    Confirm Purchase
                  </h2>
                  <p className="text-slate-500 text-xs mt-0.5">One-tap authorization · No gas fees</p>
                </div>
                {!isPending && (
                  <button
                    onClick={() => setShowConfirm(false)}
                    className="text-slate-500 hover:text-white transition-colors shrink-0 mt-0.5"
                  >
                    <X size={18} />
                  </button>
                )}
              </div>

              <div className="p-3 rounded-xl bg-valor-gold/10 border border-valor-gold/20">
                <div className="flex items-center gap-3">
                  <ItemArt item={item} color="#eab308" size="modal" />
                  <div className="min-w-0">
                    <p className="font-bold text-white text-sm truncate">{item.name}</p>
                    {(() => {
                      const gid = gunIdFromItemId(item.id)
                      if (gid) {
                        const gun = GUN_CATALOG[gid]
                        return <p className="text-[10px] text-valor-gold mt-0.5">{Math.round(gunDps(gun))} DPS · {gun.damage} DMG · {gun.fireRate} RPM</p>
                      }
                      return null
                    })()}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between py-2 border-t" style={{ borderColor: '#2a2a3a' }}>
                <span className="text-slate-400 text-sm">Total</span>
                <span className="font-black text-valor-gold text-lg">{formatGDollarNumber(item.price_g)} G$</span>
              </div>

              {error && <p className="text-red-400 text-xs -mt-2">{error}</p>}

              <div className="flex gap-3">
                <button
                  onClick={() => setShowConfirm(false)}
                  disabled={isPending}
                  className="flex-1 py-2.5 text-sm font-bold rounded-xl border text-slate-400 hover:text-white transition-colors disabled:opacity-40"
                  style={{ borderColor: '#2a2a3a' }}
                >
                  Cancel
                </button>
                <motion.button
                  onClick={handleConfirm}
                  disabled={isPending}
                  whileTap={{ scale: 0.97 }}
                  className="flex-1 py-2.5 text-sm font-black rounded-xl text-black bg-valor-gold hover:bg-valor-gold-light transition-colors disabled:opacity-60"
                >
                  {isPending ? (
                    <span className="flex items-center justify-center gap-2">
                      <motion.span
                        className="w-3.5 h-3.5 rounded-full border-2 border-black border-t-transparent inline-block"
                        animate={{ rotate: 360 }}
                        transition={{ duration: 0.7, repeat: Infinity, ease: 'linear' }}
                      />
                      Processing...
                    </span>
                  ) : (
                    'Sign & Buy'
                  )}
                </motion.button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
