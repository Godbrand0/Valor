/**
 * Player-sent transactions.
 *
 * GoodDollar's builder analytics count a player only when their OWN wallet sends a
 * transaction to a Valor contract. So game records (battles, runs, rewards, the
 * character claim) are now signed by the backend and sent from the player's wallet.
 * Gas stays free: the relay tops the wallet up with a little CELO first.
 *
 * See apps/api/src/services/outbox.rs for the server side.
 */
import { createPublicClient, encodeFunctionData, http, keccak256, parseAbi, stringToBytes, type Address, type Hex, type WalletClient } from 'viem'
import { activeChain } from '@/editions/chain'
import { authedFetch } from './playerAuth'

const CELO_RPC_URL = process.env.NEXT_PUBLIC_CELO_RPC_URL ?? 'https://forno.celo.org'

// A wallet must hold gas LIMIT x MAX fee up front (about twice the real cost): a
// purchase or reward claim needs ~0.125-0.145 CELO on hand at a 200 gwei base fee. Ask
// for a top-up below this, or those sends are refused and the relay takes them.
const MIN_PLAY_GAS_WEI = 200_000_000_000_000_000n // 0.2 CELO (the server refills to 0.45)

function publicClient() {
  return createPublicClient({ chain: activeChain(), transport: http(CELO_RPC_URL) })
}

async function waitForBalance(account: Address, minWei: bigint, timeoutMs: number): Promise<boolean> {
  const client = publicClient()
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if ((await client.getBalance({ address: account })) >= minWei) return true
    await new Promise((r) => setTimeout(r, 2500))
  }
  return false
}

/** Make sure the wallet can pay for its records. Our relay pays; never the player. */
export async function ensurePlayGas(
  account: Address,
  walletClient: WalletClient | undefined,
  purpose: 'play' | 'purchase' = 'play',
): Promise<boolean> {
  const client = publicClient()
  if ((await client.getBalance({ address: account })) >= MIN_PLAY_GAS_WEI) return true
  const res = await authedFetch(
    `/players/${account}/gas-topup?purpose=${purpose}`,
    { method: 'POST' },
    account,
    walletClient,
    { background: true },
  ).catch(() => null)
  if (!res || !res.ok) return false
  return waitForBalance(account, MIN_PLAY_GAS_WEI, 30_000)
}

/** How long a wallet prompt may stay open before the relay takes the record instead. */
const PROMPT_TIMEOUT_MS = 90_000

/** Send one signed record from the player's wallet; resolves once it is mined. Gives up
 *  if the wallet hasn't returned a hash within PROMPT_TIMEOUT_MS (a prompt left open, or
 *  a wallet that never answers), so nothing waits on it forever. */
export async function sendPlayerTx(walletClient: WalletClient, account: Address, to: Address, data: Hex): Promise<Hex> {
  const hash = await Promise.race([
    walletClient.sendTransaction({ account, chain: activeChain(), to, data }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('wallet did not answer in time')), PROMPT_TIMEOUT_MS)),
  ])
  // Wait for it before the next one, so two records never race for the same nonce.
  const receipt = await publicClient().waitForTransactionReceipt({ hash, timeout: 60_000 })
  if (receipt.status !== 'success') throw new Error(`transaction reverted: ${hash}`)
  return hash
}

/** Purchases and gifts sent from the player's own wallet (any wallet). Switched on
 *  with NEXT_PUBLIC_PLAYER_SENT_PURCHASES=1; needs no contract upgrade. */
export const PLAYER_SENT_PURCHASES = process.env.NEXT_PUBLIC_PLAYER_SENT_PURCHASES === '1'

const POOL_PAY_ABI = parseAbi([
  'function payWithPermit(address to, uint256 amount, address feeTo, uint256 fee, bytes32 ref, uint256 permitValue, uint256 deadline, uint8 v, bytes32 r, bytes32 s)',
])

/** A one-time key for a payment; the server derives the same on-chain ref from it. */
export function newPayKey(): string {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)
}

/** Must match apps/api services/payments.rs `payment_ref`. */
export function paymentRef(purpose: string, wallet: string, key: string): Hex {
  return keccak256(stringToBytes(`pay:${purpose}:${wallet.toLowerCase()}:${key}`))
}

/**
 * Pay G$ through the main reward pool from the player's own wallet (a duel stake,
 * debt or withdrawal), using the permit they just signed for the pool. Returns the
 * hash if it was mined; undefined on any failure, and the server then has the relay
 * make the same payment with the same permit (it can never be taken twice).
 */
export async function trySendPoolPayment(
  walletClient: WalletClient, account: Address, pool: Address,
  p: { purpose: string; key: string; to: Address; amount: bigint; feeTo?: Address; fee?: bigint; permitValue: bigint; deadline: bigint; v: number; r: Hex; s: Hex },
): Promise<Hex | undefined> {
  const data = encodeFunctionData({
    abi: POOL_PAY_ABI, functionName: 'payWithPermit',
    args: [p.to, p.amount, p.feeTo ?? '0x0000000000000000000000000000000000000000', p.fee ?? 0n,
      paymentRef(p.purpose, account, p.key), p.permitValue, p.deadline, p.v, p.r, p.s],
  })
  return trySendFromPlayer(walletClient, account, pool, data)
}

const MARKET_ABI = parseAbi([
  'function purchaseWithPermit(address buyer, uint256 itemId, uint256 deadline, uint8 v, bytes32 r, bytes32 s)',
  'function giftWithPermit(address payer, address recipient, uint256 itemId, uint256 deadline, uint8 v, bytes32 r, bytes32 s, bytes giftSig)',
])

export function purchaseCalldata(buyer: Address, itemId: bigint, deadline: bigint, v: number, r: Hex, s: Hex): Hex {
  return encodeFunctionData({ abi: MARKET_ABI, functionName: 'purchaseWithPermit', args: [buyer, itemId, deadline, v, r, s] })
}

export function giftCalldata(payer: Address, recipient: Address, itemId: bigint, deadline: bigint, v: number, r: Hex, s: Hex, giftSig: Hex): Hex {
  return encodeFunctionData({ abi: MARKET_ABI, functionName: 'giftWithPermit', args: [payer, recipient, itemId, deadline, v, r, s, giftSig] })
}

/**
 * Try to send a purchase/gift from the player's own wallet. Returns the hash only if
 * it was mined successfully; on ANY failure returns undefined and the caller falls
 * back to the relay with the same (still unused) permit, so the player is never
 * charged twice and never stuck.
 */
export async function trySendFromPlayer(walletClient: WalletClient, account: Address, to: Address, data: Hex): Promise<Hex | undefined> {
  try {
    if (!(await ensurePlayGas(account, walletClient, 'purchase'))) return undefined
    return await sendPlayerTx(walletClient, account, to, data)
  } catch (err) {
    console.warn('[playerTx] player send failed, using the relay instead:', err)
    return undefined
  }
}
