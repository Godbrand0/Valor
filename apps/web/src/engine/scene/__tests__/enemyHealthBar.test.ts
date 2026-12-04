import { describe, it, expect } from 'vitest'
import { healthBarColor, healthBarScale, healthBarOpacity, stepDamageTrail, HEALTH_BAR_RANGE } from '../enemyHealthBar'

describe('enemy health bar', () => {
  it('goes green → amber → red as health falls', () => {
    expect(healthBarColor(1)).toBe('#4ade80')
    expect(healthBarColor(0.5)).toBe('#fbbf24')
    expect(healthBarColor(0.2)).toBe('#ef4444')
  })

  it('shrinks with distance, within limits', () => {
    expect(healthBarScale(2)).toBeGreaterThan(healthBarScale(20))
    expect(healthBarScale(0)).toBeLessThanOrEqual(1.15)
    expect(healthBarScale(1000)).toBeGreaterThanOrEqual(0.55)
  })

  it('an untouched enemy reads quieter than a hurt one, and bars fade out at the edge of range', () => {
    expect(healthBarOpacity(1, 5)).toBeLessThan(healthBarOpacity(0.7, 5))
    expect(healthBarOpacity(0.7, HEALTH_BAR_RANGE)).toBe(0)
    expect(healthBarOpacity(0.7, HEALTH_BAR_RANGE - 2.5)).toBeCloseTo(0.5)
  })

  it('the damage trail drains down to the real value and snaps up to healing', () => {
    let t = stepDamageTrail(1, 0.6, 0.1)  // just hit: trail still shows most of the lost chunk
    expect(t).toBeGreaterThan(0.6)
    for (let i = 0; i < 20; i++) t = stepDamageTrail(t, 0.6, 0.05)
    expect(t).toBe(0.6)                   // caught up
    expect(stepDamageTrail(0.6, 0.9, 0.05)).toBe(0.9)
  })
})
