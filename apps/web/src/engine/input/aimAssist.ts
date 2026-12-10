/**
 * @module input/aimAssist
 * @description Mobile aim assist: how hard the view is pulled toward a nearby
 * enemy while you fire or aim down sights on a phone.
 *
 * What it replaced, and why players called it "sensitivity around the middle of
 * the screen": any enemy within ~17° of the crosshair pulled the view by up to 22%
 * of the remaining angle EVERY FRAME, whatever you were doing with your finger. At
 * 60fps that's ~60°/s toward a target 10° off — faster than a deliberate aiming
 * drag — so near the middle of the screen your swipe stopped doing what it did
 * everywhere else: sticky going past a target, then a jump onto it.
 *
 * Now the pull:
 *   - only acts on targets close to the crosshair (CONE), ramping in from the cone's
 *     edge instead of grabbing the moment a target enters it;
 *   - is a rate in real time (frame-rate independent) with a hard cap in rad/s;
 *   - never acts against the finger: a frame where your own look moves AWAY from the
 *     target gets no pull at all.
 * It helps you settle onto someone you're already aiming at; it can't take the
 * camera away from you.
 */

export const ASSIST = {
  /** Radians from the crosshair a target must be within (~8°). */
  CONE: 0.14,
  /** Full strength inside this fraction of the cone; fades to 0 at the edge. */
  INNER: 0.4,
  /** Exponential pull rate (1/s) while firing / while aiming down sights. */
  RATE_FIRE: 4,
  RATE_ADS: 2.5,
  /** Hard cap on the pull's turn speed (rad/s) — about 34° / 20° per second. */
  MAX_FIRE: 0.6,
  MAX_ADS: 0.35,
} as const;

/**
 * One frame of pull. `errYaw/errPitch` = target minus current view (rad);
 * `inYaw/inPitch` = how far the player's OWN look turned the view this frame (rad).
 * Returns the correction to add to yaw / pitch.
 */
export function assistPull(
  errYaw: number, errPitch: number,
  inYaw: number, inPitch: number,
  dt: number, firing: boolean,
): [number, number] {
  const err = Math.hypot(errYaw, errPitch);
  if (!(err > 1e-5) || err > ASSIST.CONE || dt <= 0) return [0, 0];

  // Never fight the finger.
  const inMag = Math.hypot(inYaw, inPitch);
  if (inMag > 1e-6 && (inYaw * errYaw + inPitch * errPitch) < 0) return [0, 0];

  const inner = ASSIST.CONE * ASSIST.INNER;
  const t = err <= inner ? 1 : 1 - (err - inner) / (ASSIST.CONE - inner);
  const fade = t * t * (3 - 2 * t); // smoothstep: no felt edge

  const rate = firing ? ASSIST.RATE_FIRE : ASSIST.RATE_ADS;
  const cap = (firing ? ASSIST.MAX_FIRE : ASSIST.MAX_ADS) * dt;
  const step = Math.min(err * (1 - Math.exp(-rate * dt)) * fade, cap);
  return [(errYaw / err) * step, (errPitch / err) * step];
}

/** Finger travel (px, since the lock was taken) that counts as "I'm aiming myself". */
export const LOCK_BREAK_PX = 6;
