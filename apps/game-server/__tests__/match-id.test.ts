/** UUIDv7 match ids (S4-T12, R50-08-00). */
import { describe, expect, it } from "vitest";
import { createMatchIds, newMatchId } from "../src/rooms/matchId.js";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const timeOf = (id: string) => Number.parseInt(id.replace("-", "").slice(0, 12), 16);

/** Every id is valid, and they are unique and already in sorted order. */
function expectInOrder(ids: string[]): void {
  for (const id of ids) expect(id).toMatch(UUID_V7);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual(ids);
}

describe("match ids", () => {
  it("are UUIDv7 with the current time, and sort in creation order", () => {
    const before = Date.now();
    const ids = Array.from({ length: 5_000 }, newMatchId);
    expectInOrder(ids);
    expect(timeOf(ids[0]!)).toBeGreaterThanOrEqual(before);
    expect(timeOf(ids[0]!)).toBeLessThanOrEqual(Date.now());
  });

  it("sort in creation order within one millisecond, even past the counter's range", () => {
    const next = createMatchIds(() => 1_800_000_000_000);
    const ids = Array.from({ length: 10_000 }, next);
    expectInOrder(ids);
    // Only the counter running out may move the time on: at least 2048 ids fit into each millisecond.
    expect(timeOf(ids[2_000]!)).toBe(1_800_000_000_000);
    expect(timeOf(ids.at(-1)!)).toBeLessThanOrEqual(1_800_000_000_004);
  });

  it("stay in order when the clock goes back", () => {
    let now = 1_800_000_000_000;
    const next = createMatchIds(() => now);
    const ids = [next()];
    now -= 60_000;
    ids.push(next(), next());
    now += 60_001;
    ids.push(next());
    expectInOrder(ids);
  });
});
