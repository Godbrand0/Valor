import { describe, it, expect } from 'vitest';
import {
  initialJumpState, stepJump, groundHeightAt, solidBoxesFor, JUMP_APEX, STEP_UP,
  type JumpState,
} from '../jump';
import { slideMove, type CoverBox } from '../FpsSim';

const CRATE: CoverBox = { x: 0, z: -3, w: 2, d: 1.2, h: 1.35 };  // typical cover crate
const WALL: CoverBox = { x: 4, z: 0, w: 0.6, d: 10, h: 4 };
const R = 0.35;
const DT = 1 / 60;

/** Run the player like the scene does: slide horizontally against what's solid at
 *  these feet, then step the vertical axis. */
function run(s: JumpState, pos: { x: number; z: number }, boxes: CoverBox[], frames: number,
  vel: [number, number] = [0, 0], jumpOnFrame = -1) {
  let peak = s.feetY;
  const events = { jumped: 0, landed: 0, mantled: 0, climbed: 0 };
  for (let i = 0; i < frames; i++) {
    if (!s.mantle) { // a climb owns the body; no steering mid-climb
      const solid = solidBoxesFor(s.feetY, boxes);
      const [nx, nz] = slideMove(pos.x, pos.z, pos.x + vel[0] * DT, pos.z + vel[1] * DT, R, solid);
      pos.x = nx; pos.z = nz;
    }
    const r = stepJump(s, DT, pos.x, pos.z, boxes, i === jumpOnFrame, vel[0] !== 0 || vel[1] !== 0);
    if (r.pos) { pos.x = r.pos.x; pos.z = r.pos.z; }
    if (r.jumped) events.jumped++;
    if (r.landed) events.landed++;
    if (r.mantled) events.mantled++;
    if (r.climbed) events.climbed++;
    peak = Math.max(peak, s.feetY);
  }
  return { peak, events };
}

describe('climbing a ledge', () => {
  it('jumping into a crate catches the ledge and climbs onto it over a short, smooth move', () => {
    const tall: CoverBox = { x: 0, z: -3, w: 2, d: 1.2, h: 1.45 }; // too tall to just jump onto
    const s = initialJumpState();
    const pos = { x: 0, z: -1.8 };
    const ys: number[] = [];
    let started = -1, done = -1;
    for (let i = 0; i < 90; i++) {
      const { events } = run(s, pos, [tall], 1, [0, -4], i === 0 ? 0 : -1);
      ys.push(s.feetY);
      if (events.mantled && started < 0) started = i;
      if (events.climbed) { done = i; break; }
    }
    expect(started).toBeGreaterThanOrEqual(0);
    expect(done).toBeGreaterThan(started);
    // A visible move, not a pop: 0.3–0.6 s from catch to standing.
    const secs = (done - started) * DT;
    expect(secs).toBeGreaterThan(0.3);
    expect(secs).toBeLessThan(0.6);
    // Height never jumps more than a few cm between frames during the climb.
    for (let i = started + 1; i <= done; i++) expect(Math.abs(ys[i] - ys[i - 1])).toBeLessThan(0.12);
    // Finished standing on top, inside the footprint.
    expect(s.grounded).toBe(true);
    expect(s.feetY).toBeCloseTo(tall.h, 5);
    expect(Math.abs(pos.z - tall.z)).toBeLessThan(tall.d / 2);
  });

  it('the climb never moves the body through the crate edge', () => {
    const tall: CoverBox = { x: 0, z: -3, w: 2, d: 1.2, h: 1.45 };
    const s = initialJumpState();
    const pos = { x: 0, z: -1.8 };
    for (let i = 0; i < 90; i++) {
      run(s, pos, [tall], 1, [0, -4], i === 0 ? 0 : -1);
      const insideFoot = Math.abs(pos.x - tall.x) < tall.w / 2 && Math.abs(pos.z - tall.z) < tall.d / 2;
      if (insideFoot) expect(s.feetY).toBeGreaterThan(tall.h - 0.05);
    }
  });
});

describe('jumping', () => {
  it('a standing jump rises about JUMP_APEX and lands back on the floor', () => {
    const s = initialJumpState();
    const { peak, events } = run(s, { x: 0, z: 5 }, [], 90, [0, 0], 0);
    expect(peak).toBeGreaterThan(JUMP_APEX * 0.9);
    expect(peak).toBeLessThan(JUMP_APEX * 1.1);
    expect(events).toEqual({ jumped: 1, landed: 1, mantled: 0, climbed: 0 });
    expect(s.feetY).toBe(0);
    expect(s.grounded).toBe(true);
  });

  it('no double jump: a second press in the air does nothing', () => {
    const s = initialJumpState();
    run(s, { x: 0, z: 5 }, [], 10, [0, 0], 0);
    expect(s.grounded).toBe(false);
    const r = stepJump(s, DT, 0, 5, [], true, false);
    expect(r.jumped).toBe(false);
  });

  it('running and jumping at a crate lands you ON it, and walking off drops you down', () => {
    const s = initialJumpState();
    const pos = { x: 0, z: 0 };
    // Run at the crate (−z) and jump just short of it.
    run(s, pos, [CRATE], 56, [0, -4], 8);
    expect(s.grounded).toBe(true);
    expect(s.feetY).toBeCloseTo(CRATE.h, 5);
    expect(Math.abs(pos.z - CRATE.z)).toBeLessThan(CRATE.d / 2 + 0.25);
    // Keep walking: off the far edge and back to the floor.
    run(s, pos, [CRATE], 60, [0, -4]);
    expect(s.feetY).toBe(0);
    expect(pos.z).toBeLessThan(CRATE.z - CRATE.d / 2);
  });

  it('on top of a crate you walk freely; on the floor it blocks you', () => {
    expect(solidBoxesFor(0, [CRATE])).toContain(CRATE);
    expect(solidBoxesFor(CRATE.h, [CRATE])).not.toContain(CRATE);
  });

  it('walls stay walls: you cannot jump or climb onto a 4 m wall', () => {
    const s = initialJumpState();
    const pos = { x: 2, z: 0 };
    const { peak } = run(s, pos, [WALL], 90, [4, 0], 5);
    expect(peak).toBeLessThan(JUMP_APEX * 1.1);
    expect(pos.x).toBeLessThan(WALL.x - WALL.w / 2);
    expect(s.feetY).toBe(0);
  });

  it('never ends a frame inside a crate, from any approach', () => {
    for (let jumpAt = 0; jumpAt < 30; jumpAt += 3) {
      for (const speed of [2, 4, 6]) {
        const s = initialJumpState();
        const pos = { x: 0.3, z: 0 };
        for (let i = 0; i < 120; i++) {
          run(s, pos, [CRATE], 1, [0, -speed], i === jumpAt ? 0 : -1);
          const inside = Math.abs(pos.x - CRATE.x) < CRATE.w / 2 && Math.abs(pos.z - CRATE.z) < CRATE.d / 2
            && s.feetY < CRATE.h - 0.05;
          expect(inside, `jumpAt ${jumpAt} speed ${speed} frame ${i}`).toBe(false);
        }
      }
    }
  });

  it('a low kerb is stepped onto without jumping', () => {
    const kerb: CoverBox = { x: 0, z: -2, w: 4, d: 2, h: STEP_UP - 0.05 };
    const s = initialJumpState();
    const pos = { x: 0, z: 0 };
    run(s, pos, [kerb], 40, [0, -3]);
    expect(s.feetY).toBeCloseTo(kerb.h, 5);
    expect(groundHeightAt(pos.x, pos.z, s.feetY, [kerb])).toBeCloseTo(kerb.h, 5);
  });
});
