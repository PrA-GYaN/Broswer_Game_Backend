/** What makes a bot move like a person: how it turns its view, and how its aim wanders. For both modes. */

/** So much of a turn takes no time at all, in radians a tick: enough to keep up with somebody who runs past. In Classic they do so closer by. */
const EASY_TURN = 0.07;
export const EASY_TURN_CLASSIC = 0.14;
/** Of the rest it makes this part in each tick, so that it slows down towards the end. */
const TURN_SHARE = 0.35;
/** 690° a second. A full turn takes a third of a second. */
const FASTEST_TURN = 0.4;
/** The aim takes at least this long, in ticks, from one error to the next. */
const DRIFT_TICKS = 10;
/** It changes its target only for somebody whose distance is less than this part of the last one's. Otherwise it would turn from one to the other and back while both are as far away. */
export const MUCH_CLOSER = 0.7;

/** How far off an aim is, in radians. */
export interface AimError {
  readonly yaw: number;
  readonly pitch: number;
}

/** An aim that is never quite still: it goes from one error to the next, and is there at `until`. */
export interface Drift {
  readonly from: AimError;
  readonly to: AimError;
  readonly since: number;
  readonly until: number;
}

export const STEADY: Drift = { from: { yaw: 0, pitch: 0 }, to: { yaw: 0, pitch: 0 }, since: 0, until: 0 };

/** One tick of a turn, the short way round. */
export function turned(from: number, to: number, easy = EASY_TURN): number {
  const left = wrapAngle(to - from);
  const size = Math.abs(left);
  if (size <= easy) return to;
  return wrapAngle(from + Math.sign(left) * Math.min(FASTEST_TURN, easy + TURN_SHARE * (size - easy)));
}

/** Slow at both ends, as a hand moves. */
export function errorAt({ from, to, since, until }: Drift, tick: number): AimError {
  const t = until <= since ? 1 : Math.min(1, Math.max(0, (tick - since) / (until - since)));
  const part = t * t * (3 - 2 * t);
  return { yaw: from.yaw + (to.yaw - from.yaw) * part, pitch: from.pitch + (to.pitch - from.pitch) * part };
}

/**
 * Off to the next error, which is reached at the tick of the next shot. A gun that fires
 * faster than a hand can move shoots several times on the way: that one keeps going to the
 * error it has.
 */
export function drifting(drift: Drift, next: AimError, tick: number, nextShot: number): Drift {
  if (tick < drift.until) return drift;
  return { from: errorAt(drift, tick), to: next, since: tick, until: Math.max(nextShot, tick + DRIFT_TICKS) };
}

/** The same angle in [-π, π], the range an input accepts. */
export function wrapAngle(angle: number): number {
  if (angle > Math.PI) return angle - 2 * Math.PI;
  return angle < -Math.PI ? angle + 2 * Math.PI : angle;
}
