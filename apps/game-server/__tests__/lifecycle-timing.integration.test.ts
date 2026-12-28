/**
 * The two parts of a match room's life that can only be shown by waiting: the
 * production durations, and the 20 s hold in an empty room. They run at the same
 * time, in rooms of their own.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { ARENA_ROOM } from "@pragyan0000/arena-protocol";
import { afterAll, beforeAll, describe, it } from "vitest";
import { HUMANS_ONLY, closed, exists, matchServer, seenBy, untilPhase } from "./match-server.js";

const logs: Array<Record<string, unknown>> = [];
const server = matchServer(2572, logs);
const { join, roomOf, cutConnection } = server;

beforeAll(server.start);
afterAll(server.stop);

describe.concurrent("the production timings (R80-05-00, R80-06-00, R80-07-00)", () => {
  it("wait 10 s, count down 5 s, lock, and show the results for 10 s", { timeout: 60_000 }, async ({ expect }) => {
    const start = performance.now();
    const a = await join(HUMANS_ONLY);
    const b = await join(HUMANS_ONLY);
    const elapsed = () => performance.now() - start;
    await untilPhase(a, "countdown", 15_000);
    expect(elapsed()).toBeGreaterThan(9_000);
    expect(elapsed()).toBeLessThan(11_500);
    const late = await join(HUMANS_ONLY); // still allowed during the countdown
    expect(late.roomId).toBe(a.roomId);
    await untilPhase(a, "playing", 10_000);
    expect(elapsed()).toBeGreaterThan(14_000);
    expect(elapsed()).toBeLessThan(17_000);
    expect((await join(HUMANS_ONLY)).roomId).not.toBe(a.roomId);

    await b.leave();
    await late.leave();
    await untilPhase(a, "ended");
    const endedAt = performance.now();
    expect(seenBy(a).scores[a.sessionId]).toMatchObject({ placement: 1 });
    expect(Object.keys(seenBy(a).scores)).toHaveLength(3); // those who left are still listed
    await closed(a);
    expect(performance.now() - endedAt).toBeGreaterThan(9_000);
    expect(performance.now() - endedAt).toBeLessThan(11_500);
    await expect.poll(() => exists(a.roomId)).toBe(false);
  });
});

describe.concurrent("a lone player (R30-09-00, R80-01-00)", () => {
  it("is playing against 5 bots about 8 s after joining, long before the 15 s allowed", { timeout: 30_000 }, async ({ expect }) => {
    const start = performance.now();
    const a = await join(ARENA_ROOM);
    await untilPhase(a, "playing", 15_000);
    expect(performance.now() - start).toBeGreaterThan(7_000);
    expect(performance.now() - start).toBeLessThan(10_000);
    const players = Object.values(seenBy(a).players);
    expect(players).toHaveLength(6);
    expect(players.filter((p) => p.bot && p.name.startsWith("[BOT] "))).toHaveLength(5);
    await a.leave();
    await expect.poll(() => exists(a.roomId), { timeout: 3_000 }).toBe(false); // bots alone don't keep a room
  });
});

describe.concurrent("empty rooms (R30-21-00, R85-06)", () => {
  it("wait for held slots first, and are disposed when the holds run out", { timeout: 40_000 }, async ({ expect }) => {
    const [a, b] = [await join(), await join()];
    await untilPhase(a, "playing");
    cutConnection(a);
    cutConnection(b);
    await expect.poll(() => roomOf(a).clients.length).toBe(0);
    await sleep(5_000);
    expect(await exists(a.roomId)).toBe(true);
    await expect.poll(() => exists(a.roomId), { timeout: 20_000 }).toBe(false);
    expect(logs.filter((l) => l["level"] === "error")).toEqual([]);
  });
});
