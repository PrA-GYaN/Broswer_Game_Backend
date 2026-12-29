/**
 * Counts of rejected traffic by reason (S2-T07). Process-wide and in memory:
 * they reset on restart, and S7 exports them as game_input_rejected_total.
 *
 * - schema:     a message that isn't valid (the sender is kicked)
 * - budget:     one per player per tick in which inputs waited for a credit
 *               (the inputs stay queued)
 * - queue_full: an input dropped because the player's queue was full
 * - rate_limit: a connection kicked for its message rate or message size
 * - cooldown:   one per action that wasn't ready: before the fire interval or the
 *               cooldown was over, during a reload, RELOAD with a full magazine, or
 *               SHIELD with a gun (the rest of the input counts)
 * - dead:       one per action of a dead player
 */
export const REJECTION_REASONS = ["schema", "budget", "queue_full", "rate_limit", "cooldown", "dead"] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

const counts: Record<RejectionReason, number> = { schema: 0, budget: 0, queue_full: 0, rate_limit: 0, cooldown: 0, dead: 0 };

export function countRejection(reason: RejectionReason, times = 1): void {
  counts[reason] += times;
}

/** A copy of the counts since the process started. */
export function rejectionCounts(): Readonly<Record<RejectionReason, number>> {
  return { ...counts };
}
