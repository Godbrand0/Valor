import { describe, it, expect } from 'vitest'
import { equipPlan, GUN_ITEM_ID, AMMO_ITEM_ID, ATTACHMENT_ITEM_ID, FIELD_KIT_ITEM_ID } from '../guns'
import type { InventoryItem } from '@/types'

const inv = (rows: Array<[string, boolean]>): InventoryItem[] =>
  rows.map(([item_id, equipped]) => ({ wallet_address: '0xabc', item_id, equipped, acquired_at: '2026-01-01T00:00:00Z' }))

describe('equipPlan', () => {
  it('a new gun replaces the equipped gun and leaves ammo and attachments alone', () => {
    const plan = equipPlan(inv([
      [GUN_ITEM_ID.smg, true],
      [GUN_ITEM_ID.marksman, false],
      [AMMO_ITEM_ID.tracer, true],
      [ATTACHMENT_ITEM_ID.red_dot, true],
    ]), GUN_ITEM_ID.marksman)
    expect(plan).toEqual({ off: [GUN_ITEM_ID.smg] })
  })

  it('a pistol only replaces a pistol, so you keep a primary AND a pistol', () => {
    expect(equipPlan(inv([[GUN_ITEM_ID.assault_rifle, true], [GUN_ITEM_ID.longhorn, false]]), GUN_ITEM_ID.longhorn))
      .toEqual({ off: [] })
    expect(equipPlan(inv([[GUN_ITEM_ID.assault_rifle, true], [GUN_ITEM_ID.longhorn, true], [GUN_ITEM_ID.breacher, false]]), GUN_ITEM_ID.breacher))
      .toEqual({ off: [GUN_ITEM_ID.assault_rifle] })
  })

  it('ammo replaces ammo only', () => {
    const plan = equipPlan(inv([
      [GUN_ITEM_ID.smg, true],
      [AMMO_ITEM_ID.tracer, true],
      [AMMO_ITEM_ID.incendiary, false],
    ]), AMMO_ITEM_ID.incendiary)
    expect(plan).toEqual({ off: [AMMO_ITEM_ID.tracer] })
  })

  it('an attachment replaces only the one in the same slot', () => {
    // red_dot and acog_scope are both optics; the suppressor is a barrel.
    const plan = equipPlan(inv([
      [ATTACHMENT_ITEM_ID.red_dot, true],
      [ATTACHMENT_ITEM_ID.suppressor, true],
      [ATTACHMENT_ITEM_ID.acog_scope, false],
    ]), ATTACHMENT_ITEM_ID.acog_scope)
    expect(plan).toEqual({ off: [ATTACHMENT_ITEM_ID.red_dot] })
  })

  it('nothing to swap when nothing of that kind is equipped, or it is already on', () => {
    expect(equipPlan(inv([[GUN_ITEM_ID.smg, false]]), GUN_ITEM_ID.smg)).toEqual({ off: [] })
    expect(equipPlan(inv([[GUN_ITEM_ID.smg, true]]), GUN_ITEM_ID.smg)).toEqual({ off: [] })
  })

  it('items outside the combat loadout have no one-tap equip', () => {
    expect(equipPlan([], FIELD_KIT_ITEM_ID.nvg)).toBeNull()
    expect(equipPlan([], 'not-an-item')).toBeNull()
  })
})
