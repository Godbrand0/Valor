'use client'

import { useEffect, useRef } from 'react'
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
 * External wallets (MetaMask, WalletConnect) prompt for every send, so they send only
 * the records the server flags `player_sends` (character creation, one "run finished"
 * per run, duel steps): one prompt each, enough to count them as an active player.
 * Their per-wave records go to the relay at once, which still counts every
 * transaction. The relay tops up gas and refunds what players spend.
 *
 * Anything rejected or failed is handed to the relay. If the tab closes, the
 * server's worker sends it after the record's grace period. Nothing is lost.
 */
export default function OnchainOutbox({ wallet }: { wallet: string }) {
  const walletClient = useActiveWalletClient()
  const { source } = useResolvedAuth()
  const busy = useRef(false)
  const handled = useRef(new Set<string>())
  // While the server says it isn't switched on yet, only re-check every few minutes.
  const quietUntil = useRef(0)

  useEffect(() => {
    if (!walletClient) return
    let stopped = false
    const account = wallet as Address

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
        const external = source !== 'magic'
        // External wallets: hand every per-wave record to the relay FIRST, so none of
        // them waits behind a prompt the player hasn't answered yet.
        if (external) {
          for (const item of body.items) {
            if (stopped || item.player_sends || handled.current.has(item.id)) continue
            handled.current.add(item.id)
            await post(`${item.id}/relay`)
          }
        }
        for (const item of body.items) {
          if (stopped || handled.current.has(item.id)) continue
          if (external && !item.player_sends) continue
          handled.current.add(item.id)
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
    // A re-arm (or anything else) that just queued a payment asks to be sent now.
    const onNudge = () => { quietUntil.current = 0; void tick() }
    window.addEventListener('valor:outbox', onNudge)
    return () => {
      stopped = true; clearInterval(timer)
      window.removeEventListener('focus', onFocus); window.removeEventListener('valor:outbox', onNudge)
    }
  }, [wallet, walletClient, source])

  return null
}
