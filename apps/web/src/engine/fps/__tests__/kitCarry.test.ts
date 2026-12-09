import { describe, it, expect } from 'vitest';
import { FpsSim, FPS_TUNING } from '../FpsSim';

const A = FPS_TUNING.ARMOR;
const fresh = () => new FpsSim({ enemies: [], rng: () => 0 });

describe('kit carried from a cleared op into the next', () => {
  it('carries the armor you are wearing and the free pickups, not bought stock', () => {
    const a = fresh();
    a.setSupplies(2, 1);                 // bought: 2 plates, 1 grenade
    a.armor = A.MAX - A.PLATE / 2;       // wearing most of two plates
    a.platesSpare += 1;                  // + one picked up off the floor
    const kit = a.kitCarry();
    expect(kit).toEqual({ armor: A.MAX - A.PLATE / 2, freePlates: 1, freeGrenades: 0 });

    const b = fresh();
    b.applyCarry(kit);
    expect(b.armor).toBe(A.MAX - A.PLATE / 2);
    // Bought stock arrives later from the server; the free plate stays on top of it.
    b.setSupplies(2, 1);
    expect(b.platesSpare).toBe(3);
    expect(b.grenades).toBe(1);
  });

  it('never carries more than the caps', () => {
    const b = fresh();
    b.applyCarry({ armor: 999, freePlates: 99, freeGrenades: 99 });
    expect(b.armor).toBe(A.MAX);
    expect(b.platesSpare).toBe(A.CARRY);
    expect(b.grenades).toBe(FPS_TUNING.GRENADE_CARRY);
  });

  it('a death in the op still strips the armor (that rule is unchanged)', () => {
    const b = fresh();
    b.applyCarry({ armor: A.PLATE, freePlates: 0, freeGrenades: 0 });
    b.resetEncounter();
    expect(b.armor).toBe(0);
  });
});
