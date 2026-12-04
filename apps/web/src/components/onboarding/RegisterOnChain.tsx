'use client'

import { useEffect, useRef, useState } from 'react'
import type { Address, Hex, WalletClient } from 'viem'
import { Loader2 } from 'lucide-react'
import { authedFetch } from '@/lib/playerAuth'
import { ensurePlayGas, sendPlayerTx } from '@/lib/playerTx'

interface OutboxItem { id: string; kind: string; to: Address; data: Hex }

/**
 * Signup step for EXTERNAL wallets (MetaMask, WalletConnect): register the new
 * character on-chain with one signature from the player's own wallet.
 *
 * That first transaction is what makes a new player count, in GoodDollar's builder
 * analytics, as both an active user and an onboarded wallet (its first transaction
 * with Valor within 24 hours of verifying). On a phone an external wallet only opens
 * from a tap, so this is a deliberate step with a big Sign button rather than a
 * background request. Gas is topped up while the step shows, so the tap goes straight
 * to the wallet. "Skip" lets the relay register it instead (it still lands, but the
 * player isn't counted until they sign something later).
 *
 * Magic wallets never see this: theirs is sent silently in the background.
 */
export default function RegisterOnChain({
  wallet, walletClient, onDone,
}: { wallet: string; walletClient: WalletClient | undefined; onDone: () => void }) {
  const account = wallet as Address
  const [item, setItem] = useState<OutboxItem | null>(null)
  const [ready, setReady] = useState(false)
  const [signing, setSigning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const done = useRef(false)

  const finish = () => { if (!done.current) { done.current = true; onDone() } }
  const post = (path: string, body?: unknown) =>
    authedFetch(`/players/${account}/onchain/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }, account, walletClient, { background: true }).catch(() => null)

  // Find the character record and get gas ready. Nothing to sign → carry on.
  useEffect(() => {
    if (!walletClient) return
    let cancelled = false
    ;(async () => {
      try {
        for (let i = 0; i < 4 && !cancelled; i++) {
          const res = await authedFetch(`/players/${account}/onchain`, { method: 'GET' }, account, walletClient, { background: true })
          if (res.ok) {
            const body = (await res.json()) as { live: boolean; items: OutboxItem[] }
            if (!body.live) { finish(); return }
            const rec = body.items.find((x) => x.kind === 'character')
            if (rec) {
              if (!cancelled) setItem(rec)
              await ensurePlayGas(account, walletClient)
              if (!cancelled) setReady(true)
              return
            }
          }
          await new Promise((r) => setTimeout(r, 1500))
        }
        finish()
      } catch { finish() }
    })()
    // Never leave a new player stuck on "Preparing…": carry on to the game, and the
    // relay registers the character instead.
    const giveUp = setTimeout(() => { if (!cancelled) setReady((r) => { if (!r) finish(); return r }) }, 25_000)
    return () => { cancelled = true; clearTimeout(giveUp) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, walletClient])

  // The tap: the wallet request starts inside it, so the phone opens the wallet app.
  const sign = async () => {
    if (!item || !walletClient || signing) return
    setSigning(true); setError(null)
    try {
      const hash = await sendPlayerTx(walletClient, account, item.to, item.data)
      await post(`${item.id}/sent`, { tx_hash: hash })
      finish()
    } catch {
      setSigning(false)
      setError('The signature didn\'t go through. Try again, or skip for now.')
    }
  }

  const skip = async () => {
    if (item) await post(`${item.id}/relay`)
    finish()
  }

  return (
    <div className="fixed inset-0 z-60 flex flex-col items-center justify-center gap-5 px-6 text-center" style={{ background: '#04030c' }}>
      <p className="text-[10px] text-slate-500 uppercase tracking-[0.2em] font-bold">Last step</p>
      <h1 className="font-display font-black text-white text-2xl leading-tight">Register your fighter on-chain</h1>
      <p className="text-slate-400 text-sm max-w-xs leading-relaxed">
        One signature in your wallet puts your character on Celo under your own address.
        Gas is on Valor; nothing is charged.
      </p>
      <button
        onClick={() => { void sign() }}
        disabled={!item || !ready || signing}
        className="w-full max-w-xs min-h-14 rounded-xl bg-valor-gold text-black font-black text-base disabled:opacity-50 flex items-center justify-center gap-2"
      >
        {signing ? <><Loader2 className="animate-spin" size={18} /> Check your wallet…</>
          : !ready ? <><Loader2 className="animate-spin" size={18} /> Preparing…</>
          : 'Sign & continue'}
      </button>
      {error && <p className="text-red-400 text-xs max-w-xs">{error}</p>}
      <button onClick={() => { void skip() }} disabled={signing} className="text-xs text-slate-500 hover:text-slate-300 disabled:opacity-40">
        Skip for now
      </button>
    </div>
  )
}
