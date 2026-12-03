'use client'

import { useEffect, useRef } from 'react'
import type { Address, Hex } from 'viem'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { useResolvedAuth } from '@/hooks/useResolvedAuth'
import { authedFetch } from '@/lib/playerAuth'
import { ensurePlayGas, sendPlayerTx } from '@/lib/playerTx'

interface OutboxItem { id: string; kind: string; to: Address; data: Hex }

const POLL_MS = 15_000

/**
 * Sends the player's signed game records from their own wallet, in the background.
 *
 * - Magic (email/Google) wallets sign silently, so every record goes out from the
 *   player's wallet and they count as the transaction sender.
 * - External wallets (MetaMask, WalletConnect) would get a popup per record, so only
 *   the one-time character claim is sent from their wallet; everything else is
 *   handed to the relay straight away.
 * - Anything that fails is handed to the relay. If the tab closes, the server's
 *   worker sends it after a short grace period. Nothing is shown to the player.
 */
export default function OnchainOutbox({ wallet }: { wallet: string }) {
  const { source } = useResolvedAuth()
  const walletClient = useActiveWalletClient()
  const busy = useRef(false)
  const handled = useRef(new Set<string>())
  // While the server says it isn't switched on yet, only re-check every few minutes.
  const quietUntil = useRef(0)

  useEffect(() => {
    if (!walletClient) return
    let stopped = false
    const account = wallet as Address
    const silent = source === 'magic'

    const post = (path: string, body?: unknown) =>
      authedFetch(`/players/${account}/onchain/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }, account, walletClient, { background: true }).catch(() => null)

    async function tick() {
      if (busy.current || stopped || Date.now() < quietUntil.current) return
      busy.current = true
      try {
        const res = await authedFetch(`/players/${account}/onchain`, { method: 'GET' }, account, walletClient, { background: true })
        if (!res.ok) return
        const body = (await res.json()) as { live: boolean; items: OutboxItem[] }
        if (!body.live) { quietUntil.current = Date.now() + 5 * 60_000; return }
        let gasReady: boolean | null = null
        for (const item of body.items) {
          if (stopped || handled.current.has(item.id)) continue
          handled.current.add(item.id)
          const playerSends = silent || item.kind === 'character'
          if (!playerSends) { await post(`${item.id}/relay`); continue }
          try {
            if (gasReady === null) gasReady = await ensurePlayGas(account, walletClient)
            if (!gasReady) { await post(`${item.id}/relay`); continue }
            const hash = await sendPlayerTx(walletClient!, account, item.to, item.data)
            await post(`${item.id}/sent`, { tx_hash: hash })
          } catch (err) {
            console.warn('[outbox] player send failed, handing to relay:', err)
            await post(`${item.id}/relay`)
          }
        }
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
    return () => { stopped = true; clearInterval(timer); window.removeEventListener('focus', onFocus) }
  }, [wallet, source, walletClient])

  return null
}
