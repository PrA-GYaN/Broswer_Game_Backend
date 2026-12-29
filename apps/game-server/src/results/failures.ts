/**
 * Results that could not be recorded (RES-06). Process-wide and in memory, like the
 * counts in rejections.ts: it resets on restart, and a later sprint exports it
 * as game_result_write_failures_total.
 */
let failures = 0;

export function countResultWriteFailure(): void {
  failures++;
}
export function resultWriteFailures(): number {
  return failures;
}
