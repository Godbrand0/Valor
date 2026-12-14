'use client'

import { useState, useEffect, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useSignOut } from '@/hooks/useSignOut'
import { useGoodDollarIdentity } from '@/hooks/useGoodDollarIdentity'
import { recordVerificationThroughValor } from '@/lib/gooddollar'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { useAuthedFetch } from '@/hooks/useAuthedFetch'

/**
 * GoodDollar appends `verified` and `reason` (base64) to the callback URL when it
 * sends someone back from the face check.
 */
function readFaceCheckResult(): { verified: string | null; reason: string | null } {
  const params = new URLSearchParams(window.location.search)
  const decode = (value: string | null) => {
    if (value === null || value === 'true' || value === 'false') return value
    try { return atob(decodeURIComponent(value)) } catch { return value }
  }
  return { verified: decode(params.get('verified')), reason: decode(params.get('reason')) }
}

/** Keeps a record of who got stuck here, so it can be looked into without waiting to be told. */
function reportVerificationProblem(walletAddress: string, detail: string): void {
  const api = process.env.NEXT_PUBLIC_API_URL
  if (!api) return
  void fetch(`${api}/client-errors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({
      message: `VERIFY: ${detail}`,
      url: window.location.href,
      wallet_address: walletAddress,
    }),
  }).catch(() => {})
}

interface Props {
  walletAddress: `0x${string}`
  onVerified: () => void
}

export default function IdentityVerification({ walletAddress, onVerified }: Props) {
  const { send: authed } = useAuthedFetch()
  const setVerified    = usePlayerStore((s) => s.setVerified)
  const signOut = useSignOut()
  const { status, faceVerifyUrl, error, check, getFaceVerifyUrl, reset } = useGoodDollarIdentity()
  // Start in the checking state: the mount effect auto-runs the whitelist
  // check immediately, so we show the spinner rather than flashing the
  // "Verification Required" button for a frame first.
  const [signing, setSigning] = useState(true)
  const autoChecked = useRef(false)
  // True once a re-check has come back "no", so the button never looks dead.
  const [stillUnverified, setStillUnverified] = useState(false)
  const reportedRecheck = useRef(false)
  // What GoodDollar said on the way back, if this visit is a return from it.
  const [faceCheckPassed, setFaceCheckPassed] = useState<boolean | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    const { verified, reason } = readFaceCheckResult()
    if (verified === null && reason === null) return
    if (verified === 'true' || verified === 'false') setFaceCheckPassed(verified === 'true')
    reportVerificationProblem(walletAddress, `returned from GoodDollar, verified=${verified}, reason=${reason ?? 'none'}`)
  }, [walletAddress])

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(walletAddress)
      setCopyState('copied')
      setTimeout(() => setCopyState('idle'), 1800)
    } catch {
      setCopyState('failed')
    }
  }

  // Detection only: read-only whitelist check keyed to the wallet address.
  // Needs no Magic wallet / signature, so it works on every device and lets
  // an already-verified account skip straight through without re-verifying.
  async function handleVerify() {
    console.log('[IdentityVerification] handleVerify started')
    setSigning(true)
    try {
      const verified = await check(walletAddress)
      if (verified) {
        console.log('[IdentityVerification] handleVerify: verified, proceeding')
        setVerified(true)
        recordVerificationThroughValor(walletAddress, authed)
        setTimeout(onVerified, 900)
      } else {
        console.log('[IdentityVerification] handleVerify: not whitelisted')
      }
    } catch (err) {
      console.error('[IdentityVerification] handleVerify encountered unexpected error:', err)
    } finally {
      setSigning(false)
      console.log('[IdentityVerification] handleVerify finished, signing state cleared')
    }
  }

  // Generating the face-verify link requires a wallet SIGNATURE (Magic), so it
  // stays behind an explicit click rather than running on mount.
  async function handleContinueVerification() {
    setSigning(true)
    try {
      const url = faceVerifyUrl ?? (await getFaceVerifyUrl(walletAddress))
      if (url) window.location.href = url
    } catch (err) {
      console.error('[IdentityVerification] handleContinueVerification error:', err)
    } finally {
      setSigning(false)
    }
  }

  // Auto-detect verification for EVERYONE on mount — no button click needed.
  // Already-whitelisted accounts (verified before, on any device / session)
  // pass straight through to character select; unverified accounts fall into
  // the normal face-verify flow.
  useEffect(() => {
    if (status === 'idle' && !autoChecked.current) {
      autoChecked.current = true
      console.log('[IdentityVerification] Auto-check triggered on mount')
      handleVerify()
    }
  }, [status])

  // GoodDollar's own "please wait, redirecting when complete" page sometimes
  // never redirects. If the user gives up and switches back to this tab
  // manually, re-check immediately instead of leaving them stuck on the
  // "Continue with Verification" prompt.
  useEffect(() => {
    function handleVisible() {
      if (document.visibilityState === 'visible' && status === 'not_whitelisted' && !signing) {
        console.log('[IdentityVerification] Tab regained focus while not_whitelisted — auto rechecking')
        handleRecheckAfterFV()
      }
    }
    document.addEventListener('visibilitychange', handleVisible)
    window.addEventListener('focus', handleVisible)
    return () => {
      document.removeEventListener('visibilitychange', handleVisible)
      window.removeEventListener('focus', handleVisible)
    }
  }, [status, signing])

  async function handleRecheckAfterFV() {
    console.log('[IdentityVerification] handleRecheckAfterFV started')
    setSigning(true)
    try {
      const verified = await check(walletAddress)
      if (verified) {
        console.log('[IdentityVerification] handleRecheckAfterFV: verified, proceeding')
        setVerified(true)
        recordVerificationThroughValor(walletAddress, authed)
        setTimeout(onVerified, 900)
      } else {
        console.log('[IdentityVerification] handleRecheckAfterFV: still not whitelisted')
        setStillUnverified(true)
        if (!reportedRecheck.current) {
          reportedRecheck.current = true
          reportVerificationProblem(walletAddress, 're-check found no approval on chain')
        }
      }
    } catch (err) {
      console.error('[IdentityVerification] handleRecheckAfterFV encountered unexpected error:', err)
    } finally {
      setSigning(false)
      console.log('[IdentityVerification] handleRecheckAfterFV finished')
    }
  }

  const isChecking = signing || status === 'checking'

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (isChecking) {
      console.log('[IdentityVerification] Spinner/checking state active. Setting safety timeout.')
      timer = setTimeout(() => {
        console.warn('[IdentityVerification] Safety timeout reached! Resetting verification status and state.')
        reset()
        setSigning(false)
      }, 45000) // longer than the Celo read and the approval check together
    }
    return () => {
      if (timer) {
        console.log('[IdentityVerification] Clearing safety timeout.')
        clearTimeout(timer)
      }
    }
  }, [isChecking, reset])
  const showButton = status === 'idle' && !signing

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center overflow-y-auto px-6 py-14" style={{ background: '#04030c' }}>
      <div className="fixed inset-0 pointer-events-none" style={{
        background: 'radial-gradient(ellipse 60% 40% at 50% 55%, rgba(59,130,246,0.06), transparent)',
      }} />

      {status !== 'whitelisted' && (
        <button
          onClick={() => signOut()}
          className="absolute right-5 z-20 text-xs text-slate-600 hover:text-slate-300 transition-colors font-medium tracking-wide"
          // top-5 alone sits behind the iOS status bar in standalone PWA mode
          // (viewport-fit=cover draws content under it) — offset past the inset too.
          style={{ top: 'calc(env(safe-area-inset-top, 0px) + 20px)' }}
        >
          Sign out
        </button>
      )}

      {/* my-auto centres the content, and still lets a short screen scroll to all of it. */}
      <div className="my-auto flex w-full shrink-0 flex-col items-center">
      <AnimatePresence mode="wait">

        {/* ── IDLE: verify prompt ──────────────────────────────────── */}
        {showButton && (
          <motion.div
            key="idle"
            className="relative z-10 flex flex-col items-center gap-6 max-w-sm w-full text-center"
            initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.35 }}
          >
            <div className="w-16 h-16 rounded-full flex items-center justify-center"
              style={{ background: 'rgba(59,130,246,0.08)', border: '2px solid rgba(59,130,246,0.22)' }}>
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                <path d="M12 2a5 5 0 1 1 0 10A5 5 0 0 1 12 2zm0 12c-5.33 0-8 2.67-8 4v2h16v-2c0-1.33-2.67-4-8-4z"
                  fill="#3b82f6" fillOpacity="0.8" />
              </svg>
            </div>

            <div>
              <p className="font-display font-black text-white text-2xl">Verification Required</p>
              <p className="text-slate-400 text-sm mt-2 leading-relaxed">
                Valor is a real-people-only game. A quick GoodDollar identity check keeps every warrior genuine.
              </p>
            </div>

            <motion.button
              onClick={handleVerify}
              whileHover={{ scale: 1.02, filter: 'brightness(1.1)' }}
              whileTap={{ scale: 0.97 }}
              className="w-full py-4 font-display font-black uppercase tracking-widest text-sm rounded-xl"
              style={{ background: '#3b82f6', color: '#fff' }}
            >
              Verify Identity
            </motion.button>
          </motion.div>
        )}

        {/* ── CHECKING: wallet prompt in progress ─────────────────── */}
        {isChecking && (
          <motion.div
            key="checking"
            className="relative z-10 flex flex-col items-center gap-5 text-center"
            initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
          >
            <motion.div
              className="w-14 h-14 rounded-full border-2"
              style={{ borderColor: '#3b82f6', borderTopColor: 'transparent' }}
              animate={{ rotate: 360 }}
              transition={{ duration: 0.9, repeat: Infinity, ease: 'linear' }}
            />
            <div>
              <p className="font-display font-black text-white text-xl">Checking your identity...</p>
              <p className="text-slate-500 text-sm mt-1">Check your wallet if prompted — this is free.</p>
            </div>
          </motion.div>
        )}

        {/* ── NOT WHITELISTED: redirected to GoodDollar ───────────── */}
        {status === 'not_whitelisted' && !signing && (
          <motion.div
            key="fv"
            className="relative z-10 flex flex-col items-center gap-6 max-w-sm w-full text-center"
            initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35 }}
          >
            <div className="w-16 h-16 rounded-full flex items-center justify-center"
              style={{ background: 'rgba(59,130,246,0.08)', border: '2px solid rgba(59,130,246,0.22)' }}>
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                <path d="M12 2a5 5 0 1 1 0 10A5 5 0 0 1 12 2zm0 12c-5.33 0-8 2.67-8 4v2h16v-2c0-1.33-2.67-4-8-4z"
                  fill="#3b82f6" fillOpacity="0.8" />
              </svg>
            </div>

            <div>
              <p className="font-display font-black text-white text-2xl">Complete Verification</p>
              <p className="text-slate-400 text-sm mt-2 leading-relaxed">
                Complete a GoodDollar identity check to enter Valor. Takes under 60 seconds — your data stays private.
              </p>
            </div>

            <motion.button
              onClick={handleContinueVerification}
              whileHover={{ scale: 1.02, filter: 'brightness(1.1)' }}
              whileTap={{ scale: 0.97 }}
              className="w-full py-4 font-display font-black uppercase tracking-widest text-sm rounded-xl"
              style={{ background: '#3b82f6', color: '#fff' }}
            >
              Continue with Verification
            </motion.button>

            <button
              onClick={handleRecheckAfterFV}
              className="text-sm text-slate-500 hover:text-slate-300 transition-colors"
            >
              Already verified — continue
            </button>

            {(stillUnverified || faceCheckPassed !== null) && (
              <div role="status" className="px-4 py-3 rounded-xl w-full"
                style={{ background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.3)' }}>
                <p className="text-amber-300 text-sm leading-relaxed">
                  {faceCheckPassed === false
                    ? 'GoodDollar sent you back without approving this wallet.'
                    : 'GoodDollar hasn\u2019t approved this wallet yet.'}
                  {' '}Try again in a while. If it keeps happening, copy your wallet address below and send it to us.
                </p>
              </div>
            )}
          </motion.div>
        )}

        {/* ── SUCCESS ──────────────────────────────────────────────── */}
        {status === 'whitelisted' && (
          <motion.div
            key="done"
            className="relative z-10 flex flex-col items-center gap-4"
            initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 200, damping: 16 }}
          >
            <div className="w-20 h-20 rounded-full flex items-center justify-center"
              style={{ background: 'rgba(59,130,246,0.12)', border: '2px solid rgba(59,130,246,0.4)' }}>
              <svg width="36" height="36" viewBox="0 0 24 24" fill="none">
                <path d="M5 13l4 4L19 7" stroke="#3b82f6" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <p className="font-display font-black text-white text-2xl">Verified!</p>
            <p className="text-slate-400 text-sm">Entering Valor...</p>
          </motion.div>
        )}

        {/* ── ERROR ────────────────────────────────────────────────── */}
        {status === 'error' && (
          <motion.div
            key="error"
            className="relative z-10 flex flex-col items-center gap-5 max-w-sm w-full text-center"
            initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
          >
            <div className="px-4 py-3 rounded-xl w-full"
              style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
              <p className="text-red-400 text-sm">{error}</p>
            </div>
            <button onClick={reset} className="text-sm text-slate-400 hover:text-white transition-colors">
              Try again
            </button>
          </motion.div>
        )}

      </AnimatePresence>

      {status !== 'whitelisted' && (
        <div className="relative z-10 mt-6 max-w-sm w-full rounded-xl px-4 py-3 text-center"
          style={{ background: 'rgba(26,26,40,0.8)', border: '1px solid rgba(42,42,58,0.8)' }}>
          <p className="text-slate-500 text-xs uppercase tracking-widest">Your wallet address</p>
          <p className="font-mono text-slate-300 text-[11px] break-all select-all mt-1.5">{walletAddress}</p>
          <button onClick={copyAddress} className="mt-2 py-1.5 px-4 rounded-lg text-xs font-bold text-slate-200 hover:text-white transition-colors"
            style={{ border: '1px solid rgba(59,130,246,0.35)' }}>
            {copyState === 'copied' ? 'Copied' : 'Copy address'}
          </button>
          {copyState === 'failed' && (
            <p className="text-slate-500 text-xs mt-2">Couldn&apos;t copy. Press and hold the address to select it.</p>
          )}
        </div>
      )}
      </div>
    </div>
  )
}
