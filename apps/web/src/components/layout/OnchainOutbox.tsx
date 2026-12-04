'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import type { Address, Hex } from 'viem'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { useResolvedAuth } from '@/hooks/useResolvedAuth'
import { authedFetch } from '@/lib/playerAuth'
import { ensurePlayGas, sendPlayerTx } from '@/lib/playerTx'

interface OutboxItem { id: string; kind: string; to: Address; data: Hex; player_sends?: boolean }

const POLL_MS = 15_000

/**
 * Sends the player's signed game records from their own wallet, in the background.
 *
 * Magic (email/Google) wallets sign silently, so they send every record themselves:
 * each wave, battle, reward and run start, all counted as the player's own.
 *
 * External wallets (MetaMask, WalletConnect) prompt for every send, and on a phone the
 * wallet app can only be brought up from a TAP: a request started in the background
 * reaches the wallet but never opens it. So for them:
 *   - per-wave records go to the relay at once (it still counts every transaction);
 *   - the few records the server flags `player_sends` (character creation, one "run
 *     finished" per run, duel steps) wait for the player behind a small "Sign" banner,
 *     and tapping it opens the wallet for one signature. That one transaction is what
 *     counts them as an active player. The server gives these 15 minutes before the
 *     relay sends them instead, and "Not now" hands one to the relay straight away.
 *
 * Anything rejected or failed is handed to the relay. If the tab closes, the server's
 * worker sends it after the record's grace period. Nothing is lost.
 */
export default function OnchainOutbox({ wallet }: { wallet: string }) {
  const walletClient = useActiveWalletClient()
  const { source } = useResolvedAuth()
  // Signup has its own full "Register on-chain" step for the character record.
  const onboarding = usePathname()?.startsWith('/onboarding') ?? false
  const busy = useRef(false)
  const handled = useRef(new Set<string>())
  // While the server says it isn't switched on yet, only re-check every few minutes.
  const quietUntil = useRef(0)
  // External wallets: records waiting for the player's tap, and whether gas is ready
  // (topped up while the banner shows, so the tap itself goes straight to the wallet).
  const [toSign, setToSign] = useState<OutboxItem[]>([])
  const [signing, setSigning] = useState(false)
  const gasReady = useRef<boolean | null>(null)
  const account = wallet as Address
  const external = source !== 'magic'

  const post = useCallback((path: string, body?: unknown) =>
    authedFetch(`/players/${account}/onchain/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }, account, walletClient, { background: true }).catch(() => null), [account, walletClient])

  useEffect(() => {
    if (!walletClient) return
    let stopped = false

    async function tick() {
      if (busy.current || stopped || Date.now() < quietUntil.current) return
      busy.current = true
      try {
        const res = await authedFetch(`/players/${account}/onchain`, { method: 'GET' }, account, walletClient, { background: true })
        if (!res.ok) return
        const body = (await res.json()) as { live: boolean; items: OutboxItem[] }
        if (!body.live) { quietUntil.current = Date.now() + 5 * 60_000; return }

        if (external) {
          // Per-wave records: straight to the relay, no prompt.
          for (const item of body.items) {
            if (stopped || item.player_sends || handled.current.has(item.id)) continue
            handled.current.add(item.id)
            await post(`${item.id}/relay`)
          }
          // The rest wait for a tap on the banner.
          const waiting = body.items.filter((i) => i.player_sends && !handled.current.has(i.id))
          if (!stopped) setToSign(waiting)
          if (waiting.length && gasReady.current === null) {
            gasReady.current = await ensurePlayGas(account, walletClient)
            if (!gasReady.current) {
              // No gas to be had: let the relay send them rather than leave the banner up.
              for (const item of waiting) { handled.current.add(item.id); await post(`${item.id}/relay`) }
              if (!stopped) setToSign([])
            }
          }
          return
        }

        // Magic: send every record from the player's own wallet, silently.
        for (const item of body.items) {
          if (stopped || handled.current.has(item.id)) continue
          handled.current.add(item.id)
          try {
            if (gasReady.current === null) gasReady.current = await ensurePlayGas(account, walletClient)
            if (!gasReady.current) { await post(`${item.id}/relay`); continue }
            const hash = await sendPlayerTx(walletClient!, account, item.to, item.data)
            await post(`${item.id}/sent`, { tx_hash: hash })
          } catch (err) {
            console.warn('[outbox] player send failed, handing to relay:', err)
            await post(`${item.id}/relay`)
          }
        }
        // Gas is re-checked on the next batch (it may have been spent since).
        gasReady.current = null
      } catch {
        // Network blip: the next tick (or the server's worker) picks it up.
      } finally {
        busy.current = false
      }
    }

    void tick()
    const timer = setInterval(() => void tick(), POLL_MS)
    const onFocus = () => void tick()
    window.addEventListener('focus', onFocus)
    // A re-arm (or anything else) that just queued a payment asks to be sent now.
    const onNudge = () => { quietUntil.current = 0; void tick() }
    window.addEventListener('valor:outbox', onNudge)
    return () => {
      stopped = true; clearInterval(timer)
      window.removeEventListener('focus', onFocus); window.removeEventListener('valor:outbox', onNudge)
    }
  }, [account, walletClient, external, post])

  // The tap: the wallet request starts right here, inside the tap, so the phone opens
  // the wallet app. One record per tap; the banner stays up while more are waiting.
  const signNext = useCallback(async () => {
    const item = toSign[0]
    if (!item || !walletClient || signing) return
    setSigning(true)
    handled.current.add(item.id)
    try {
      const hash = await sendPlayerTx(walletClient, account, item.to, item.data)
      await post(`${item.id}/sent`, { tx_hash: hash })
    } catch (err) {
      console.warn('[outbox] signature declined or failed, handing to relay:', err)
      await post(`${item.id}/relay`)
    } finally {
      gasReady.current = null
      setToSign((s) => s.filter((i) => i.id !== item.id))
      setSigning(false)
    }
  }, [toSign, walletClient, signing, account, post])

  const skipNext = useCallback(async () => {
    const item = toSign[0]
    if (!item) return
    handled.current.add(item.id)
    setToSign((s) => s.filter((i) => i.id !== item.id))
    await post(`${item.id}/relay`)
  }, [toSign, post])

  if (!external || onboarding || toSign.length === 0) return null
  const what = toSign[0].kind === 'character' ? 'your new character' : 'your run'
  return (
    <div
      role="dialog"
      aria-label="Sign to record on-chain"
      className="fixed left-1/2 -translate-x-1/2 z-[200] w-[min(92vw,420px)] rounded-xl border border-valor-gold/40 bg-[#0b0a14]/95 px-4 py-3 shadow-2xl flex items-center gap-3"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
    >
      <div className="flex-1 min-w-0">
        <p className="text-white text-sm font-bold">Record {what} on-chain</p>
        <p className="text-slate-400 text-[11px]">
          1 signature in your wallet{toSign.length > 1 ? ` · ${toSign.length} waiting` : ''} · gas is on Valor
        </p>
      </div>
      <button
        onClick={() => { void skipNext() }}
        disabled={signing}
        className="shrink-0 text-[11px] text-slate-500 hover:text-slate-300 disabled:opacity-40"
      >
        Not now
      </button>
      <button
        onClick={() => { void signNext() }}
        disabled={signing}
        className="shrink-0 px-3 min-h-9 rounded-lg bg-valor-gold text-black text-xs font-black disabled:opacity-60"
      >
        {signing ? 'Check wallet…' : 'Sign'}
      </button>
    </div>
  )
}
