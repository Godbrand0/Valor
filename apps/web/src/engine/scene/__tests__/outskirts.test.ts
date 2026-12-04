import { describe, it, expect } from 'vitest';
import {
  hillHeight, treesForTile, housesForTile, grassForTile, tilesAround,
  TILE, INNER, VALLEY_Y, COMPOUND_HALF_D, GRASS_HALF_W,
} from '../outskirtsLayout';

const ENDLESS = { ends: false };
const AUTHORED = { ends: true };

describe('outskirts terrain', () => {
  it('is flat (just under the floor) everywhere a fight can happen', () => {
    for (let x = -INNER; x <= INNER; x += 0.5)
      for (let z = -200; z <= 50; z += 3.7) expect(hillHeight(x, z, ENDLESS)).toBe(VALLEY_Y);
    for (let x = -INNER; x <= INNER; x += 0.5)
      for (let z = -COMPOUND_HALF_D; z <= COMPOUND_HALF_D; z += 0.5) expect(hillHeight(x, z, AUTHORED)).toBe(VALLEY_Y);
  });

  it('rises into hills that stand clear above a 4 m wall', () => {
    let tallest = 0;
    for (let z = 0; z < TILE; z += 1) tallest = Math.max(tallest, hillHeight(INNER + 28, z, ENDLESS));
    expect(tallest).toBeGreaterThan(6);
  });

  it('endless terrain repeats exactly every TILE, so tiles meet without a seam', () => {
    for (let x = -80; x <= 80; x += 3.3)
      for (const z of [0, 7.5, 19, 33.1]) {
        expect(hillHeight(x, z, ENDLESS)).toBeCloseTo(hillHeight(x, z - TILE, ENDLESS), 9);
        expect(hillHeight(x, z, ENDLESS)).toBeCloseTo(hillHeight(x, z - 5 * TILE, ENDLESS), 9);
      }
  });

  it('an authored compound is wrapped by hills at its ends too', () => {
    expect(hillHeight(0, COMPOUND_HALF_D + 30, AUTHORED)).toBeGreaterThan(3);
    expect(hillHeight(0, -(COMPOUND_HALF_D + 30), AUTHORED)).toBeGreaterThan(3);
  });
});

describe('outskirts placement', () => {
  it('no tree or house ever stands on the playfield', () => {
    for (const opts of [ENDLESS, AUTHORED]) {
      for (const z0 of tilesAround(0)) {
        for (const t of treesForTile(z0, 'ashfall', opts)) {
          expect(Math.abs(t.x)).toBeGreaterThan(INNER + 2);
          if (opts.ends && Math.abs(t.x) < INNER + 2.5) expect(Math.abs(t.z)).toBeGreaterThan(COMPOUND_HALF_D);
        }
        for (const h of housesForTile(z0, opts)) expect(Math.abs(h.x) - h.w / 2).toBeGreaterThan(INNER);
      }
    }
  });

  it('every house sits on the ground (no corner floating) and its roof shows over the wall', () => {
    for (const z0 of tilesAround(0)) {
      for (const h of housesForTile(z0, ENDLESS)) {
        for (const ox of [-h.w / 2, h.w / 2]) for (const oz of [-h.d / 2, h.d / 2]) {
          // The footprint corners are at or above the house's base: sunk in, never hanging.
          expect(hillHeight(h.x + ox, h.z + oz, ENDLESS)).toBeGreaterThanOrEqual(h.y);
        }
        expect(h.y + 4.4).toBeGreaterThan(4); // ridge line (2.8 m walls + 1.6 m roof) clears a 4 m wall
      }
    }
  });

  it('trees stand on the hillside, not in the air', () => {
    for (const t of treesForTile(0, 'proving', ENDLESS)) {
      expect(t.y).toBeLessThanOrEqual(hillHeight(t.x, t.z, ENDLESS));
      expect(t.y).toBeGreaterThan(hillHeight(t.x, t.z, ENDLESS) - 0.5);
    }
  });

  it('grass grows only on the compound floor, within its tile', () => {
    for (const g of grassForTile(TILE * 3)) {
      expect(Math.abs(g.x)).toBeLessThanOrEqual(GRASS_HALF_W);
      expect(g.z).toBeGreaterThanOrEqual(TILE * 3);
      expect(g.z).toBeLessThan(TILE * 4);
    }
  });

  it('every client sees the same land (deterministic)', () => {
    expect(treesForTile(0, 'rift', ENDLESS)).toEqual(treesForTile(0, 'rift', ENDLESS));
    expect(grassForTile(0)).toEqual(grassForTile(0));
  });
});
