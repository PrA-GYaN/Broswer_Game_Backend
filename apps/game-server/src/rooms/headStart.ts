/**
 * The head start of a new bullet (LAG-06, ADR-012): what makes up for the shooter's
 * delay instead of the rewind a laser shot gets. A pure function of its argument.
 */
import { MAX_HEAD_START_TICKS, TICK_RATE } from "@pragyan0000/arena-game-core";

/**
 * Whole ticks a bullet flies at once when it is fired: the shooter's smoothed RTT, rounded
 * down, and never more than MAX_HEAD_START_TICKS (100 ms). 0 before a connection's first
 * pong, and for bots. Nothing in the client's input counts, so it can't ask for more.
 */
export function headStartTicks(smoothedRttMs: number | undefined): number {
  return Math.min(MAX_HEAD_START_TICKS, Math.max(0, Math.floor(((smoothedRttMs ?? 0) * TICK_RATE) / 1000)));
}
