'use client'

import { useCallback, useState } from 'react'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { authedFetch } from '@/lib/playerAuth'
import { equipPlan } from '@/lib/guns'

/**
 * One-tap equip for a gun, ammo or attachment the player owns — used right after
 * buying one or opening a gift, so they don't have to go and find it in the
 * Loadout first.
 *
 * It keeps the loadout's rule (one gun, one ammo, one attachment per slot): what
 * the new item replaces comes off first, then the item goes on. The store is
 * updated optimistically and put back exactly as it was if any request fails.
 */
export function useEquipItem(walletAddress: string | undefined) {
  const walletClient = useActiveWalletClient()
  const setEquipped = usePlayerStore((s) => s.setEquipped)
  const [pendingId, setPendingId] = useState<string | null>(null)

  const canEquip = useCallback(
    (itemId: string) => equipPlan(usePlayerStore.getState().inventory, itemId) !== null,
    [],
  )

  /** Resolves true once the item is equipped on the server. */
  const equip = useCallback(async (itemId: string): Promise<boolean> => {
    if (!walletAddress) return false
    // Read the store at call time: a gift opened a moment ago was only just added.
    const inventory = usePlayerStore.getState().inventory
    const plan = equipPlan(inventory, itemId)
    if (!plan || !inventory.some((i) => i.item_id === itemId)) return false

    const patch = (id: string, equipped: boolean) =>
      authedFetch(`/players/${walletAddress}/inventory/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ equipped }),
      }, walletAddress, walletClient)

    setPendingId(itemId)
    for (const id of plan.off) setEquipped(id, false)
    setEquipped(itemId, true)
    const done: Array<[string, boolean]> = []
    try {
      for (const id of plan.off) {
        if (!(await patch(id, false)).ok) throw new Error('unequip failed')
        done.push([id, false])
      }
      if (!(await patch(itemId, true)).ok) throw new Error('equip failed')
      return true
    } catch {
      // Undo locally, and on the server for whatever already went through, so
      // the player is never left with nothing equipped.
      setEquipped(itemId, false)
      for (const id of plan.off) setEquipped(id, true)
      for (const [id] of done) await patch(id, true).catch(() => {})
      return false
    } finally {
      setPendingId(null)
    }
  }, [walletAddress, walletClient, setEquipped])

  return { equip, canEquip, pendingId }
}
