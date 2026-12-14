'use client'

import { useEffect } from 'react'
import { useValorAuth } from '@/hooks/useValorAuth'
import { usePlayerSync } from '@/hooks/usePlayerSync'
import { useRealtimePlayer } from '@/hooks/useRealtimePlayer'
import { useDecayMonitor } from '@/hooks/useDecayMonitor'
import { useResolvedAuth } from '@/hooks/useResolvedAuth'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { useEnsureActiveChain } from '@/hooks/useEnsureActiveChain'
import { ensurePlayerSession } from '@/lib/playerAuth'
import { usePlayerStore } from '@/stores/usePlayerStore'
import OnchainOutbox from '@/components/layout/OnchainOutbox'
import FinishSignIn from '@/components/layout/FinishSignIn'

// NOTE: the heavy first-person scene chunk is NOT warmed here. Doing it for every
// visitor cost mobile data + a parse hitch for people who never fight. It's now
// warmed on intent from the pre-fight screens (see warmFightScene()).
//
// The three character GLBs were preloaded here too, at module scope, and they broke
// that same rule twice over. AppInit is mounted by the ROOT layout, so this ran on
// every route for every visitor, signed out ones included:
//
//   • it fetched ~6 MB of avatars (berserker 1.4 MB + phantom 1.3 MB + sentinel
//     3.3 MB) before the visitor had done anything. Someone landing on `/` and
//     tapping straight into a fight paid for all three and used none — the fight
//     renders operator.glb, a fourth model entirely;
//   • and importing `useGLTF` from @react-three/drei HERE put drei (and three) in
//     the root bundle, so every page shipped the 3D stack whether or not it drew
//     anything. That is the parse hitch the note above was written to avoid.
//
// Nothing regresses by dropping it: the screens that actually show an avatar load
// it on mount, and character select already warms the neighbouring classes on
// intent (CharacterSelectScreen calls CharacterViewer.preload as you scroll).

export default function AppInit() {
  useValorAuth()
  const { address } = useResolvedAuth()
  const walletClient = useActiveWalletClient()
  const player = usePlayerStore((s) => s.player)
  usePlayerSync(address)
  useRealtimePlayer(address)
  useDecayMonitor()
  useEnsureActiveChain()

  // Sign the player session once the wallet is ready, so the first gated
  // call (daily claim, inventory, etc.) doesn't stall on a signature prompt —
  // it's already there by the time anything needs it. ensurePlayerSession
  // itself is a no-op if a valid session for this wallet already exists.
  useEffect(() => {
    if (!address || !walletClient) return
    ensurePlayerSession(address, walletClient)
  }, [address, walletClient])

  // Sends the player's game records from their own wallet. Mounted here, at the
  // root, so it keeps running inside the game screens (/endless, /seasonal, /fight),
  // which sit outside the main layout: that is exactly where the records are made.
  // The sign-in banner lives here for the same reason: signup and the game screens
  // need a session too.
  if (!address) return null
  return (
    <>
      <FinishSignIn wallet={address} />
      {player && <OnchainOutbox wallet={address} />}
    </>
  )
}
