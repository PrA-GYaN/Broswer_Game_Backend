/**
 * How far back in time a shot is judged (SRS §7.6, S3-T07, ADR-004). Pure
 * functions of their arguments.
 */
import { TICK_RATE } from "@pragyan0000/arena-game-core";

/** No shot is rewound further than this, whatever the shooter's latency. */
export const MAX_REWIND_MS = 300;
/** Added to the shooter's latency for patch timing and jitter. */
export const REWIND_MARGIN_TICKS = 2;

/**
 * The longest rewind allowed, in whole ticks:
 * min(300 ms, smoothed RTT + INTERP_DELAY + 2 ticks), rounded down so that the
 * limit is never exceeded. 300 ms is 9 ticks.
 *
 * The RTT is undefined before a connection's first pong, and counts as 0 then.
 *
 * It multiplies by TICK_RATE before dividing by 1000. Dividing by TICK_MS, which
 * has no exact binary value, could turn a whole number of ticks into 8.999….
 */
export function maxRewindTicks(smoothedRttMs: number | undefined, interpDelayMs: number): number {
  const toTicks = (ms: number) => (ms * TICK_RATE) / 1000;
  return Math.floor(Math.min(toTicks(MAX_REWIND_MS), toTicks((smoothedRttMs ?? 0) + interpDelayMs) + REWIND_MARGIN_TICKS));
}

/**
 * Ticks to go back for a shot fired at `viewTick` and resolved at `currentTick`:
 * 0 for a viewTick in the future, the limit for one that is too old.
 */
export function rewindTicks(currentTick: number, viewTick: number, smoothedRttMs: number | undefined, interpDelayMs: number): number {
  return Math.min(Math.max(0, currentTick - viewTick), maxRewindTicks(smoothedRttMs, interpDelayMs));
}
