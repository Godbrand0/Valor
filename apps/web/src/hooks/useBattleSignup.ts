import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { authedFetch } from '@/lib/playerAuth'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'

/** "I'm in" for one school battle: whether this wallet has signed up, and how to. */
export function useBattleSignup(seasonId: string | undefined, wallet: string | undefined) {
  const queryClient = useQueryClient()
  const walletClient = useActiveWalletClient()
  const key = ['battle-signup', seasonId ?? '', wallet?.toLowerCase() ?? '']

  const query = useQuery({
    queryKey: key,
    queryFn: async (): Promise<boolean> => {
      const res = await fetch(`${API}/seasons/${seasonId}/signup/${wallet}`)
      if (!res.ok) throw new Error('Could not load your sign-up')
      return !!(await res.json()).signed_up
    },
    enabled: !!seasonId && !!wallet,
  })

  /** Returns 'verify' when GoodDollar verification is needed first. */
  const signUp = useCallback(async (): Promise<'ok' | 'verify'> => {
    if (!seasonId || !wallet) throw new Error('Sign in first')
    const res = await authedFetch(`/seasons/${seasonId}/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet }),
    }, wallet, walletClient)
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string; needs_verification?: boolean }
      if (json.needs_verification) return 'verify'
      throw new Error(json.error ?? 'Could not sign you up')
    }
    await queryClient.invalidateQueries({ queryKey: ['battle-signup'] })
    return 'ok'
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seasonId, wallet, walletClient, queryClient])

  return { signedUp: query.data === true, loading: query.isLoading, signUp }
}
