'use client'

import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, RefreshCw, Coins } from 'lucide-react'
import { useGoodDollarClaim } from '@/hooks/useGoodDollarClaim'
import { useGoodDollarIdentity } from '@/hooks/useGoodDollarIdentity'
import { useGBalance } from '@/hooks/useGBalance'

interface Props {
  walletAddress: `0x${string}`
  /** 'card' (default, the Bank page) or 'pill' — one compact button for the home
   *  page's rewards dock. Same claim flow and modal either way. */
  variant?: 'card' | 'pill'
}

export default function DailyClaimButton({ walletAddress, variant = 'card' }: Props) {
  const [showModal, setShowModal] = useState(false)
  const [reverifying, setReverifying] = useState(false)

  const { refetch: refetchBalance } = useGBalance(walletAddress)
  const { getFaceVerifyUrl } = useGoodDollarIdentity()

  const { status, entitlement, nextClaimTime, claiming, claimStep, txHash, error, claim, refresh } =
    useGoodDollarClaim(walletAddress, () => {
      refetchBalance()
    })

  async function handleReverify() {
    setReverifying(true)
    try {
      // Same-tab redirect (not window.open) — GoodDollar's face-verify page
      // expects a top-level navigation and redirects back here itself once
      // whitelisting completes, so the user lands right back on /profile
      // with no second tab to hunt for.
      const url = await getFaceVerifyUrl(walletAddress, `${window.location.origin}/profile`)
      if (url) window.location.href = url
    } finally {
      setReverifying(false)
    }
  }

  // If GoodDollar's own redirect never fires and the user manually switches
  // back to this tab, re-check right away instead of leaving the "re-verify"
  // prompt stuck on screen.
  useEffect(() => {
    function handleVisible() {
      if (document.visibilityState === 'visible' && status === 'not_whitelisted') {
        refresh()
      }
    }
    document.addEventListener('visibilitychange', handleVisible)
    window.addEventListener('focus', handleVisible)
    return () => {
      document.removeEventListener('visibilitychange', handleVisible)
      window.removeEventListener('focus', handleVisible)
    }
  }, [status, refresh])

  async function handleClaim() {
    await claim()
    // Keep modal open on error so user can see it; close on success (txHash set)
  }

  // Close modal when success is confirmed (txHash available)
  const isSuccess = !!txHash

  const nextClaimLabel = nextClaimTime
    ? (() => {
        const ms = nextClaimTime.getTime() - Date.now()
        if (ms <= 0) return 'now'
        const h = Math.floor(ms / 3_600_000)
        const m = Math.floor((ms % 3_600_000) / 60_000)
        return h > 0 ? `${h}h ${m}m` : `${m}m`
      })()
    : null

  // The pill: one line that says what you can do right now, and does it.
  const pill = (() => {
    const base = 'flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wider backdrop-blur-md transition-colors'
    const icon = (c: string) => (
      <span className="w-6 h-6 rounded-md flex items-center justify-center shrink-0" style={{ background: `${c}22`, color: c }}><Coins size={14} /></span>
    )
    if (status === 'can_claim') return (
      <motion.button onClick={() => setShowModal(true)} whileTap={{ scale: 0.97 }} className={base}
        style={{ background: 'rgba(0,191,114,0.16)', border: '1px solid rgba(0,191,114,0.6)', color: '#5df2b0', boxShadow: '0 0 18px rgba(0,191,114,0.25)' }}>
        {icon('#00bf72')}
        <span>Claim daily G$</span>
        <span className="text-white/90 normal-case tracking-normal font-black">~{entitlement}</span>
        <span className="relative flex w-2 h-2 ml-0.5"><span className="absolute inset-0 rounded-full animate-ping" style={{ background: '#00bf72' }} /><span className="relative w-2 h-2 rounded-full" style={{ background: '#00bf72' }} /></span>
      </motion.button>
    )
    if (status === 'not_whitelisted') return (
      <button onClick={handleReverify} disabled={reverifying} className={base}
        style={{ background: 'rgba(4,3,12,0.7)', border: '1px solid rgba(234,179,8,0.45)', color: '#eab308' }}>
        {icon('#eab308')}{reverifying ? 'Opening…' : 'Verify to claim daily G$'}
      </button>
    )
    if (status === 'error') return (
      <button onClick={() => refresh()} className={base} style={{ background: 'rgba(4,3,12,0.7)', border: '1px solid rgba(255,255,255,0.12)', color: '#94a3b8' }}>
        {icon('#94a3b8')}Daily G$ · retry <RefreshCw size={12} />
      </button>
    )
    return (
      <div className={base} style={{ background: 'rgba(4,3,12,0.7)', border: '1px solid rgba(255,255,255,0.1)', color: '#64748b' }}>
        {icon('#64748b')}
        {status === 'loading' ? 'Daily G$…' : isSuccess ? 'G$ claimed!' : nextClaimLabel ? `Daily G$ · next in ${nextClaimLabel}` : 'Daily G$ claimed'}
      </div>
    )
  })()

  return (
    <>
      {variant === 'pill' ? pill : (
      /* ── Card ── */
      <div className="bg-valor-surface border border-valor-border rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-bold text-white text-sm">Daily G$</p>
            <p className="text-[10px] text-slate-500 uppercase tracking-wider mt-0.5">GoodDollar UBI</p>
          </div>
          {/* GoodDollar logo pill */}
          <div className="flex items-center gap-1.5 px-2 py-1 rounded"
            style={{ background: 'rgba(0,191,114,0.08)', border: '1px solid rgba(0,191,114,0.2)' }}>
            <span className="text-[9px] font-bold uppercase tracking-wider" style={{ color: '#00bf72' }}>GoodDollar</span>
          </div>
        </div>

        {status === 'loading' && (
          <div className="h-9 rounded-lg animate-pulse" style={{ background: 'rgba(255,255,255,0.04)' }} />
        )}

        {status === 'can_claim' && (
          <motion.button
            onClick={() => setShowModal(true)}
            whileTap={{ scale: 0.97 }}
            className="w-full py-2.5 font-black text-sm rounded-lg transition-colors"
            style={{ background: '#00bf72', color: '#04030c' }}
          >
            Claim ~{entitlement} G$
          </motion.button>
        )}

        {status === 'already_claimed' && (
          <div className="text-center py-1 flex flex-col gap-0.5">
            {isSuccess && (
              <motion.p
                className="text-sm font-bold"
                style={{ color: '#00bf72' }}
                initial={{ scale: 0.85, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
              >
                G$ claimed!
              </motion.p>
            )}
            <p className="text-xs text-slate-500">
              {nextClaimLabel ? `Next claim in ${nextClaimLabel}` : 'Claimed today'}
            </p>
          </div>
        )}

        {status === 'not_whitelisted' && (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-amber-400/80 text-center">
              Verify your GoodDollar identity to claim daily G$.
            </p>
            <div className="flex gap-2">
              <motion.button
                onClick={handleReverify}
                disabled={reverifying}
                whileTap={{ scale: 0.97 }}
                className="flex-1 py-2 text-xs font-bold rounded-lg transition-colors disabled:opacity-50"
                style={{ background: '#00bf72', color: '#04030c' }}
              >
                {reverifying ? 'Opening...' : 'Verify Identity'}
              </motion.button>
              <button
                onClick={() => refresh()}
                className="px-2.5 py-2 rounded-lg text-slate-500 hover:text-white transition-colors"
                style={{ background: 'rgba(255,255,255,0.05)' }}
                title="Check again"
              >
                <RefreshCw size={14} />
              </button>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-red-400">Could not load claim status</p>
            <button
              onClick={() => refresh()}
              className="px-2.5 py-2 rounded-lg text-slate-500 hover:text-white transition-colors shrink-0"
              style={{ background: 'rgba(255,255,255,0.05)' }}
              title="Try again"
            >
              <RefreshCw size={14} />
            </button>
          </div>
        )}
      </div>
      )}

      {/* ── Confirmation modal ── */}
      <AnimatePresence>
        {showModal && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.75)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={(e) => {
              if (e.target === e.currentTarget && !claiming) setShowModal(false)
            }}
          >
            <motion.div
              className="w-full max-w-xs rounded-2xl border flex flex-col gap-5 p-6"
              style={{ background: '#12121a', borderColor: '#2a2a3a' }}
              initial={{ opacity: 0, scale: 0.93, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              transition={{ type: 'spring', damping: 22, stiffness: 300 }}
            >
              {/* ── Header ── */}
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-display font-black text-white text-xl leading-tight">
                    {isSuccess ? 'G$ Claimed!' : 'Claim Daily G$'}
                  </h2>
                  <p className="text-slate-500 text-xs mt-0.5">
                    {isSuccess
                      ? 'Your wallet balance has been updated'
                      : claiming
                        ? claimStep
                        : 'Sign once · Direct to your wallet'}
                  </p>
                </div>
                {!claiming && (
                  <button
                    onClick={() => setShowModal(false)}
                    className="text-slate-500 hover:text-white transition-colors shrink-0 mt-0.5"
                  >
                    <X size={18} />
                  </button>
                )}
              </div>

              {/* ── Amount display ── */}
              {!isSuccess && (
                <div
                  className="flex items-center justify-between p-4 rounded-xl"
                  style={{ background: 'rgba(0,191,114,0.06)', border: '1px solid rgba(0,191,114,0.18)' }}
                >
                  <div>
                    <p className="text-[10px] uppercase tracking-widest font-bold mb-0.5"
                      style={{ color: 'rgba(0,191,114,0.6)' }}>
                      Your entitlement
                    </p>
                    <p className="font-display font-black text-white text-2xl leading-none">
                      ~{entitlement}
                      <span className="text-sm font-bold ml-1.5" style={{ color: '#00bf72' }}>G$</span>
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[9px] text-slate-600 uppercase tracking-wider">Source</p>
                    <p className="text-xs font-bold" style={{ color: '#00bf72' }}>GoodDollar</p>
                  </div>
                </div>
              )}

              {/* ── Success amount ── */}
              {isSuccess && (
                <motion.div
                  className="flex flex-col items-center gap-2 py-2"
                  initial={{ scale: 0.85, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: 'spring', damping: 18, stiffness: 280 }}
                >
                  <div className="w-14 h-14 rounded-full flex items-center justify-center"
                    style={{ background: 'rgba(0,191,114,0.12)', border: '1px solid rgba(0,191,114,0.3)' }}>
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                      <path d="M5 13l4 4L19 7" stroke="#00bf72" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                  <p className="font-display font-black text-white text-lg">
                    +{entitlement === '0' ? '~' : entitlement} G$ received
                  </p>
                  {nextClaimLabel && (
                    <p className="text-xs text-slate-500">Next claim in {nextClaimLabel}</p>
                  )}
                </motion.div>
              )}

              {error && (
                <p className="text-red-400 text-xs -mt-2 text-center">{error}</p>
              )}

              {/* ── Actions ── */}
              {!isSuccess && (
                <div className="flex gap-3">
                  <button
                    onClick={() => setShowModal(false)}
                    disabled={claiming}
                    className="flex-1 py-2.5 text-sm font-bold rounded-xl border text-slate-400 hover:text-white transition-colors disabled:opacity-40"
                    style={{ borderColor: '#2a2a3a' }}
                  >
                    Cancel
                  </button>
                  <motion.button
                    onClick={handleClaim}
                    disabled={claiming}
                    whileTap={{ scale: 0.97 }}
                    className="flex-1 py-2.5 text-sm font-black rounded-xl text-black transition-opacity disabled:opacity-60"
                    style={{ background: '#00bf72' }}
                  >
                    {claiming ? (
                      <span className="flex items-center justify-center gap-2">
                        <motion.span
                          className="w-3.5 h-3.5 rounded-full border-2 border-black border-t-transparent inline-block"
                          animate={{ rotate: 360 }}
                          transition={{ duration: 0.7, repeat: Infinity, ease: 'linear' }}
                        />
                        Claiming...
                      </span>
                    ) : (
                      'Claim G$'
                    )}
                  </motion.button>
                </div>
              )}

              {isSuccess && (
                <motion.button
                  onClick={() => setShowModal(false)}
                  whileTap={{ scale: 0.97 }}
                  className="w-full py-2.5 text-sm font-black rounded-xl text-black"
                  style={{ background: '#00bf72' }}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.2 }}
                >
                  Done
                </motion.button>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
