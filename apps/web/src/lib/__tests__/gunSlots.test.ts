import { describe, it, expect } from 'vitest'
import { equippedGunId, equippedSidearmId, gunSlot, GUN_ITEM_ID } from '../guns'
import type { InventoryItem } from '@/types'

const inv = (rows: Array<[string, boolean]>): InventoryItem[] =>
  rows.map(([item_id, equipped]) => ({ wallet_address: '0xabc', item_id, equipped, acquired_at: '2026-01-01T00:00:00Z' }))

describe('primary + pistol slots', () => {
  it('a pistol is never mistaken for your primary, and vice versa', () => {
    const i = inv([[GUN_ITEM_ID.longhorn, true], [GUN_ITEM_ID.breacher, true]])
    expect(equippedGunId(i)).toBe('breacher')
    expect(equippedSidearmId(i)).toBe('longhorn')
  })

  it('defaults: no primary → the starter, no pistol → the service sidearm', () => {
    expect(equippedSidearmId(inv([[GUN_ITEM_ID.assault_rifle, true]]))).toBe('sidearm')
    expect(equippedGunId(inv([[GUN_ITEM_ID.longhorn, true]]))).toBe('sidearm')
  })

  it('slots by class', () => {
    expect(gunSlot('longhorn')).toBe('pistol')
    expect(gunSlot('sidearm')).toBe('pistol')
    expect(gunSlot('breacher')).toBe('primary')
    expect(gunSlot('seraph_lmg')).toBe('primary')
  })
})
