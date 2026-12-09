import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useConfig } from 'wagmi'
import { readContract } from '@wagmi/core'
import { parseUnits, parseSignature } from 'viem'
import { useCallback, useState } from 'react'
import { G_TOKEN_ADDRESS } from '@/lib/constants'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { useSpender } from '@/hooks/useTransferOut'
import { newPayKey, trySendPoolPayment } from '@/lib/playerTx'
import { requirePermitDomain } from '@/editions/chain'
import { authedFetch } from '@/lib/playerAuth'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'
const G_DECIMALS = 18

const NONCES_ABI = [
  { name: 'nonces', type: 'function', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'uint256' }], stateMutability: 'view' },
] as const
const BALANCE_ABI = [
  { name: 'balanceOf', type: 'function', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }], stateMutability: 'view' },
] as const

export interface SupplyPack { id: string; name: string; plates: number; grenades: number; price_g: number }
export interface Supplies { plates: number; grenades: number; packs: SupplyPack[]; max_stock: number }

const EMPTY: Supplies = { plates: 0, grenades: 0, packs: [], max_stock: 10 }

/**
 * Armor plates and grenades the player has bought (apps/api/src/handlers/supplies.rs),
 * plus the packs on sale. Fights read the counts once at start; `useSupply`
 * reports each bought one used.
 */
export function useSupplies(walletAddress: string | undefined) {
  return useQuery({
    queryKey: ['supplies', walletAddress?.toLowerCase()],
    enabled: !!walletAddress,
    queryFn: async (): Promise<Supplies> => {
      const res = await fetch(`${API}/players/${walletAddress}/supplies`)
      if (!res.ok) return EMPTY
      const body = await res.json()
      return { ...EMPTY, ...body }
    },
    staleTime: 15_000,
  })
}

/** Buy a pack: sign one G$ permit for its exact price (relay as spender); the
 *  backend relays player → reward pool and credits the pack. */
export function useBuySupplyPack(walletAddress: string | undefined) {
  const queryClient = useQueryClient()
  const config = useConfig()
  const walletClient = useActiveWalletClient()
  const { data: spender } = useSpender()
  const relayAddress = spender?.address
  const [pendingPack, setPendingPack] = useState<string | null>(null)

  const buy = async (pack: SupplyPack): Promise<string> => {
    if (!walletAddress) throw new Error('Not signed in')
    if (!walletClient?.account) throw new Error('Wallet not connected')
    if (!relayAddress) throw new Error('Purchases are unavailable right now')
    setPendingPack(pack.id)
    try {
      const amount = parseUnits(pack.price_g.toString(), G_DECIMALS)
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 60 * 30)
      const balance = await readContract(config, {
        address: G_TOKEN_ADDRESS, abi: BALANCE_ABI, functionName: 'balanceOf', args: [walletAddress as `0x${string}`],
      })
      if (balance < amount) throw new Error('Insufficient G$ balance')
      const nonce = await readContract(config, {
        address: G_TOKEN_ADDRESS, abi: NONCES_ABI, functionName: 'nonces', args: [walletAddress as `0x${string}`],
      })
      const rawSig = await walletClient.signTypedData({
        account: walletClient.account,
        domain: requirePermitDomain(),
        types: {
          Permit: [
            { name: 'owner', type: 'address' },
            { name: 'spender', type: 'address' },
            { name: 'value', type: 'uint256' },
            { name: 'nonce', type: 'uint256' },
            { name: 'deadline', type: 'uint256' },
          ],
        },
        primaryType: 'Permit',
        message: { owner: walletAddress as `0x${string}`, spender: relayAddress, value: amount, nonce, deadline },
      })
      const { v, r, s } = parseSignature(rawSig)
      // Player payments: the player's own wallet pays through the pool; the server
      // falls back to the relay with this same permit if that doesn't land.
      let pay_key: string | undefined
      let sentHash: string | undefined
      if (spender?.kind === 'pool') {
        pay_key = newPayKey()
        sentHash = await trySendPoolPayment(walletClient, walletAddress as `0x${string}`, spender.address, {
          purpose: 'supplies', key: pay_key, to: spender.address, amount, permitValue: amount, deadline, v: Number(v), r, s,
        })
      }
      const res = await fetch(`${API}/players/${walletAddress}/supplies/buy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pack: pack.id, amount_wei: amount.toString(), deadline: Number(deadline), v: Number(v), r, s, pay_key, tx_hash: sentHash }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Purchase failed' }))
        const msg = (body.error as string) ?? 'Purchase failed'
        if (body.code === 'RELAY_OUT_OF_GAS') throw new Error(msg)
        if (msg.includes('permit')) throw new Error('Signature expired or invalid — please try again')
        throw new Error(msg)
      }
      const { tx_hash } = (await res.json()) as { tx_hash: string }
      queryClient.invalidateQueries({ queryKey: ['supplies', walletAddress.toLowerCase()] })
      queryClient.invalidateQueries({ queryKey: ['ledger-summary', walletAddress] })
      return tx_hash
    } finally {
      setPendingPack(null)
    }
  }

  return { buy, pendingPack }
}

/** For a fight: what to bring in, and how to report a bought one used. */
export function useFightSupplies(walletAddress: string | undefined) {
  const { data } = useSupplies(walletAddress)
  const walletClient = useActiveWalletClient()
  const queryClient = useQueryClient()
  const onSupplyUsed = useCallback((kind: 'plate' | 'grenade') => {
    if (!walletAddress) return
    // Background: never sign (needsTapToSign) in the middle of a fight. A dropped
    // request would otherwise hand the already-used item back for free next load,
    // so retry a couple of times before giving up.
    const report = (attemptsLeft: number): Promise<void> =>
      authedFetch(`/players/${walletAddress}/supplies/use`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }),
      }, walletAddress, walletClient, { background: true })
        .then(() => { queryClient.invalidateQueries({ queryKey: ['supplies', walletAddress.toLowerCase()] }) })
        .catch(() => (attemptsLeft > 0 ? report(attemptsLeft - 1) : undefined))
    void report(2)
  }, [walletAddress, walletClient, queryClient])
  const supplies = data ? { plates: data.plates, grenades: data.grenades } : undefined
  return { supplies, onSupplyUsed }
}
