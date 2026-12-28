/**
 * Screenshots of the game itself (public/loading), for the loaders that play
 * while a mode boots and for blurred page backgrounds. Captured in-engine with
 * the HUD hidden.
 */

export interface LoadingShot {
  src: string
  /** Where it is, shown on the slide. */
  place: string
}

export type LoaderMode = 'multiplayer' | 'campaign' | 'seasonal' | 'endless'

const S = (file: string, place: string): LoadingShot => ({ src: `/loading/${file}.jpg`, place })

export const SHOTS = {
  farm: S('open-farm', 'The farm'),
  port: S('open-port', 'Container port'),
  town: S('open-town', 'Main street'),
  crossroads: S('open-crossroads', 'Town crossroads'),
  trail: S('open-trail', 'The trail'),
  meadow: S('open-meadow', 'East meadow'),
  ashfall: S('camp-ashfall', 'Ashfall'),
  proving: S('camp-proving', 'Proving Ground'),
  rift: S('camp-rift', 'The Rift'),
  arena: S('season-arena', 'The kill-house'),
} satisfies Record<string, LoadingShot>

const OPEN_MAP = [SHOTS.farm, SHOTS.port, SHOTS.town, SHOTS.crossroads, SHOTS.trail, SHOTS.meadow]

const SETS: Record<LoaderMode, LoadingShot[]> = {
  multiplayer: OPEN_MAP,
  campaign: [SHOTS.ashfall, SHOTS.proving, SHOTS.rift, SHOTS.meadow, SHOTS.farm],
  seasonal: [SHOTS.arena, SHOTS.ashfall, SHOTS.proving, SHOTS.rift],
  endless: [SHOTS.arena, SHOTS.ashfall, SHOTS.rift, SHOTS.proving],
}

/** Campaign zone → the shot that shows it, so an op's own zone comes up first. */
const ZONE_SHOT: Record<string, LoadingShot> = {
  ASHFALL: SHOTS.ashfall,
  'PROVING GROUND': SHOTS.proving,
  'THE RIFT': SHOTS.rift,
  'THE OPEN ROAD': SHOTS.meadow,
}

const TIPS: Record<LoaderMode, string[]> = {
  multiplayer: [
    'First to 25 kills wins the round.',
    'Anyone you take down drops their gun. Press G to take it.',
    'Medkits lie all over the map. Carry as many as you find and press H to heal.',
    'You drop back in 5 seconds after a death, somewhere new.',
    'A fresh drop has a short spawn shield. Firing ends it.',
    'Press Tab for the full map. Press V to switch to third person.',
  ],
  campaign: [
    'Headshots end fights fastest.',
    'Crouch behind low cover to stay out of sight.',
    'Press V to switch between first and third person.',
    'Armor plates soak damage. Fit one before you push.',
    'Grenades flush enemies out of cover.',
  ],
  seasonal: [
    'Every wave is harder than the last. Climb as far as you can.',
    'Clear a room and the next one wakes.',
    'Press V to switch between first and third person.',
  ],
  endless: [
    'There is no exit. Each room hits harder.',
    'Clear a room and the next one wakes.',
    'Headshots end fights fastest.',
  ],
}

/** `n` shots for a mode, in a fresh random order; `first` (if given) leads. */
export function pickShots(mode: LoaderMode, n = 3, first?: LoadingShot): LoadingShot[] {
  const pool = SETS[mode].filter((s) => s !== first)
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return (first ? [first, ...pool] : pool).slice(0, n)
}

export function zoneShot(zone: string | undefined): LoadingShot | undefined {
  return zone ? ZONE_SHOT[zone] : undefined
}

export function pickTips(mode: LoaderMode, n = 3): string[] {
  const t = [...TIPS[mode]]
  for (let i = t.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[t[i], t[j]] = [t[j], t[i]]
  }
  return t.slice(0, n)
}
