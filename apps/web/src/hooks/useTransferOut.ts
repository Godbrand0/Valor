import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useConfig } from 'wagmi'
import { readContract } from '@wagmi/core'
import { parseUnits, parseSignature, isAddress } from 'viem'
import { useState } from 'react'
import { G_TOKEN_ADDRESS } from '@/lib/constants'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { requirePermitDomain } from '@/editions/chain'
import { trySendPoolPayment } from '@/lib/playerTx'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'
const G_DECIMALS = 18

const NONCES_ABI = [
  { name: 'nonces', type: 'function', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'uint256' }], stateMutability: 'view' },
] as const

const BALANCE_ABI = [
  { name: 'balanceOf', type: 'function', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }], stateMutability: 'view' },
] as const

// The backend relay wallet's own address — needed as the permit's `spender`.
// Public info (addresses aren't secret), cached indefinitely since it never changes.
// Once player payments are live the server names the main reward pool here instead
// of the relay (kind 'pool'): the player's own wallet then makes the payment through
// it. Re-checked every few minutes so a switch-over is picked up without a reload.
export type Spender = { address: `0x${string}`; kind: 'pool' | 'relay' }
export function useSpender() {
  return useQuery({
    queryKey: ['payment-spender'],
    queryFn: async (): Promise<Spender> => {
      const res = await fetch(`${API}/relay-address`)
      if (!res.ok) throw new Error('Transfer relay unavailable')
      const { address, kind } = await res.json()
      return { address, kind: kind === 'pool' ? 'pool' : 'relay' }
    },
    staleTime: 5 * 60_000,
  })
}
export function useRelayAddress() {
  const q = useSpender()
  return { ...q, data: q.data?.address }
}

// A wallet's own cheaper rate (the Break Out Lautech winners): `bps` applies to the
// first `remaining_g` G$ it withdraws, the standard rate to anything beyond.
export type WithdrawFeeDiscount = { bps: number; percent: number; remaining_g: number }
export type WithdrawFee = {
  bps: number
  percent: number
  address: `0x${string}`
  discount: WithdrawFeeDiscount | null
}

// The withdrawal fee, read from the server rather than hardcoded here. The rate
// shown to a player before they sign MUST be the rate the server charges, and a
// duplicated constant drifts the first time it changes. Falls back to 0 on a
// failed fetch so a dead endpoint understates the fee rather than inventing one.
// Pass the wallet to also get that wallet's fee discount, if it has one.
export function useWithdrawFee(walletAddress?: string) {
  return useQuery({
    queryKey: ['withdraw-fee', walletAddress ?? null],
    queryFn: async (): Promise<WithdrawFee> => {
      const qs = walletAddress ? `?wallet=${walletAddress}` : ''
      const res = await fetch(`${API}/withdraw-fee${qs}`)
      if (!res.ok) throw new Error('Fee unavailable')
      return res.json()
    },
    staleTime: 5 * 60_000,
  })
}

/// Split a gross amount the way the server does: fee rounded down, player keeps
/// the dust. Mirrors `split_fee_discounted` in the API: the first `remaining_g` of
/// the amount pays the discount rate, the rest the standard rate, and a discount
/// that is not lower than the standard rate does not apply.
export function splitWithdrawal(amountG: number, bps: number, discount?: WithdrawFeeDiscount | null) {
  const floorFee = (g: number, rate: number) => Math.floor(g * rate) / 10_000
  const useDiscount = !!discount && discount.bps < bps
  const discounted = useDiscount ? Math.min(amountG, discount!.remaining_g) : 0
  const fee = (useDiscount ? floorFee(discounted, discount!.bps) : 0) + floorFee(amountG - discounted, bps)
  return { net: amountG - fee, fee, discounted }
}

export function useTransferOut(walletAddress: string | undefined) {
  const queryClient = useQueryClient()
  const config = useConfig()
  const walletClient = useActiveWalletClient()
  const { data: spender } = useSpender()
  const relayAddress = spender?.address
  const [pending, setPending] = useState(false)

  const transfer = async (to: string, amountG: number): Promise<string> => {
    if (!walletAddress) throw new Error('Not signed in')
    if (!walletClient?.account) throw new Error('Wallet not connected')
    if (!relayAddress) throw new Error('Transfer relay unavailable')
    if (!isAddress(to)) throw new Error('Enter a valid wallet address')
    if (to.toLowerCase() === G_TOKEN_ADDRESS.toLowerCase()) {
      throw new Error('That is the G$ token contract address, not a wallet')
    }
    if (!(amountG > 0)) throw new Error('Enter an amount greater than 0')

    setPending(true)
    try {
      const amount = parseUnits(amountG.toString(), G_DECIMALS)
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 60 * 30)

      const balance = await readContract(config, {
        address: G_TOKEN_ADDRESS, abi: BALANCE_ABI, functionName: 'balanceOf',
        args: [walletAddress as `0x${string}`],
      })
      if (balance < amount) throw new Error('Insufficient G$ balance')

      const nonce = await readContract(config, {
        address: G_TOKEN_ADDRESS, abi: NONCES_ABI, functionName: 'nonces',
        args: [walletAddress as `0x${string}`],
      })

      // Sign EIP-2612 permit granting the backend relay wallet an allowance
      // for this exact amount — same primitive already used for marketplace
      // checkout, just with the relay wallet as spender instead of the
      // marketplace contract.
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
        message: {
          owner: walletAddress as `0x${string}`,
          spender: relayAddress,
          value: amount,
          nonce,
          deadline,
        },
      })

      const { v, r, s } = parseSignature(rawSig)

      // Player payments: the withdrawal goes through the pool from the player's own
      // wallet, with exactly the split the server quotes (what arrives, the fee, where
      // the fee goes). If that doesn't land, the server has the relay send it with
      // this same permit.
      let pay_key: string | undefined
      let sentHash: string | undefined
      if (spender?.kind === 'pool') {
        const qres = await fetch(`${API}/players/${walletAddress}/transfer/quote?amount_wei=${amount.toString()}`)
        if (qres.ok) {
          const q = await qres.json() as { net_wei: string; fee_wei: string; fee_to: `0x${string}`; pay_key: string; pool_payments: boolean }
          if (q.pool_payments) {
            pay_key = q.pay_key
            sentHash = await trySendPoolPayment(walletClient, walletAddress as `0x${string}`, spender.address, {
              purpose: 'withdraw', key: q.pay_key, to: to as `0x${string}`,
              amount: BigInt(q.net_wei), feeTo: q.fee_to, fee: BigInt(q.fee_wei),
              permitValue: amount, deadline, v: Number(v), r, s,
            })
          }
        }
      }

      const res = await fetch(`${API}/players/${walletAddress}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to,
          amount_wei: amount.toString(),
          deadline: Number(deadline),
          v: Number(v),
          r,
          s,
          pay_key,
          tx_hash: sentHash,
        }),
      })

      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Transfer failed' }))
        const msg = (body.error as string) ?? 'Transfer failed'
        // Relay-fuel failures are OURS, and the backend now says so explicitly.
        // Check this BEFORE the permit match: the node's out-of-gas error text
        // contains the word "permit", so the signature branch used to swallow it
        // and tell the player to re-sign — advice that could never work.
        if (body.code === 'RELAY_OUT_OF_GAS') throw new Error(msg)
        if (msg.includes('permit')) throw new Error('Signature expired or invalid — please try again')
        throw new Error(msg)
      }

      const { tx_hash } = (await res.json()) as { tx_hash: string }

      queryClient.invalidateQueries({ queryKey: ['ledger-summary', walletAddress] })
      // The withdrawal used up part of a fee-discount allowance, if the wallet has one.
      queryClient.invalidateQueries({ queryKey: ['withdraw-fee'] })
      return tx_hash
    } finally {
      setPending(false)
    }
  }

  return { transfer, pending }
}
