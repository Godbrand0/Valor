import { useCallback, useRef } from 'react'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { authedFetch, ensurePlayerSession, getPlayerSession, type PlayerSession } from '@/lib/playerAuth'

/**
 * `authedFetch` and a session getter whose identity never changes, so run and socket
 * callbacks aren't recreated (and runs restarted) when the wallet client arrives.
 *
 * On a cold load the wallet client can lag the first request by a second or two;
 * with no stored session both wait for it rather than send an unsigned request.
 */
export function useAuthedFetch() {
  const walletClient = useActiveWalletClient()
  const ref = useRef(walletClient)
  ref.current = walletClient

  const waitForSigner = async (address: string) => {
    const wallet = address.toLowerCase()
    for (let i = 0; i < 32 && getPlayerSession()?.wallet !== wallet && !ref.current; i++) {
      await new Promise((r) => setTimeout(r, 250))
    }
  }

  const send = useCallback(
    async (path: string, opts: RequestInit, address: string, authOpts: { background?: boolean } = {}) => {
      await waitForSigner(address)
      return authedFetch(path, opts, address, ref.current, authOpts)
    },
    [],
  )

  const session = useCallback(
    async (address: string, authOpts: { background?: boolean } = {}): Promise<PlayerSession | null> => {
      await waitForSigner(address)
      return ensurePlayerSession(address, ref.current, authOpts)
    },
    [],
  )

  return { send, session }
}
