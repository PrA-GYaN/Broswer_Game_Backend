/** Sprint 6 without a database: what a room hands in, the ratings, the week, retries and giving up. */
import type { Database, MatchResult } from "@arena/db";
import * as Sentry from "@sentry/node";
import { ALREADY_IN_ROOM_CODE } from "@pragyan0000/arena-protocol";
import type { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { resultWriteFailures } from "../src/results/failures.js";
import { isoWeek } from "../src/results/leaderboards.js";
import { ratingSystem } from "../src/results/ratings.js";
import { ResultRecorder } from "../src/results/recorder.js";
import { FIRST_DELAY_MS, MAX_RUNNING, RETRY_WINDOW_MS, RetryQueue } from "../src/results/RetryQueue.js";
import { setResultSink } from "../src/results/sink.js";
import { scrubEvent } from "../src/sentry.js";
import { processStats } from "../src/stats/liveStats.js";
import { SimulatedRoom } from "./simulated-room.js";

let results: MatchResult[];
beforeEach(() => {
  results = [];
  setResultSink((result) => void results.push(result));
  setRootLogger(createLogger({ level: "silent" }));
});
afterEach(() => {
  setResultSink(undefined);
  vi.useRealTimers();
});

function playing(ids: string[], bots = false) {
  const room = SimulatedRoom.start({ bots, region: "singapore", serverVersion: "abc" });
  const clients = new Map(ids.map((id) => [id, room.join(id).client]));
  room.runUntil("playing");
  return { room, leave: (id: string) => room.onLeave(clients.get(id)!) };
}

describe("the result a room hands in", () => {
  it("comes once, at the end, with everyone who was there at the start", () => {
    const { room, leave } = playing(["a", "b", "c"]);
    leave("c"); // goes on without them (R85-10-00)
    room.runUntil("ended");
    expect(results).toHaveLength(1);
    const [result] = results;
    expect(result).toMatchObject({ id: room.state.matchId, region: "singapore", mode: "ffa", map: "arena-01", serverVersion: "abc", endReason: room.matchSummary!.endReason, startedAt: room.matchRecord!.startedAt, endedAt: expect.any(Date) });
    expect(result!.players[2]).toMatchObject({ userId: "user-c", botName: null, placement: 3, deaths: 1 });
    // The numbers are game-core's, as the players saw them.
    const seen = room.matchSummary!.participants.map(({ id, name: _name, bot: _bot, ...numbers }) => ({ userId: `user-${id}`, botName: null, ...numbers }));
    expect(result!.players).toEqual(seen);
    room.runUntil("disposed");
    room.onDispose();
    expect(results).toHaveLength(1);
  });

  it("also comes when every human leaves in the middle (R80-04-00)", () => {
    const { room, leave } = playing(["a", "b"], true);
    room.runTicks(5); // too short for anybody to be eliminated
    leave("a");
    leave("b");
    expect(results).toEqual([]);
    room.onDispose();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ endReason: "abandoned", durationMs: 200 });
    const { players } = results[0]!;
    expect(players.filter((p) => p.botName?.startsWith("[BOT] ")).map((p) => p.userId)).toEqual([null, null, null, null]);
    expect(players.filter((p) => p.botName === null).map((p) => [p.userId, p.placement, p.deaths])).toEqual([["user-a", 5, 1], ["user-b", 5, 1]]);
  });

  it("does not come from a match that never started, or that the server cut short", () => {
    const early = SimulatedRoom.start();
    early.join("a");
    early.onDispose();
    const { room, leave } = playing(["a"], true);
    room.onBeforeShutdown();
    leave("a");
    room.onDispose();
    expect(results).toEqual([]);
  });
});

describe("one place per user in a room (R85-01-00)", () => {
  it("refuses a second connection, but lets somebody back in whose first one is lost", () => {
    const room = SimulatedRoom.start();
    const first = room.join("tab-1", "same");
    expect(() => room.join("tab-2", "same")).toThrow(expect.objectContaining({ code: ALREADY_IN_ROOM_CODE }));
    let released = false;
    room.allowReconnection = (() => Object.assign(new Promise(() => undefined), { reject: () => (released = true) })) as unknown as typeof room.allowReconnection;
    room.onDrop(first.client);
    room.join("tab-2", "same");
    expect([...room.state.players.keys()]).toEqual(["tab-2"]);
    expect(released).toBe(true);
    room.onDispose();
  });
});

describe("the live counts of this process (R30-24-00)", () => {
  it("have connected humans, bots, and rooms until they are gone", () => {
    const before = processStats();
    const { room, leave } = playing(["a", "b"], true);
    const rise = () => {
      const now = processStats();
      return [now.humans - before.humans, now.bots - before.bots, now.rooms - before.rooms];
    };
    expect(rise()).toEqual([2, 4, 1]);
    leave("a");
    expect(rise()).toEqual([1, 4, 1]);
    room.onDispose();
    expect(rise()).toEqual([0, 0, 0]);
  });
});

describe("ratings (RES-02)", () => {
  const { initial, rate } = ratingSystem;
  it("start at 0, rise for the winner and are equal for a draw, whatever numbers the placements have", () => {
    expect(initial).toEqual({ mu: 25, sigma: 25 / 3, ordinal: 0 });
    const [first, second, third] = rate([1, 4, 4].map((placement) => ({ skill: initial, placement })));
    expect(first!.mu).toBeGreaterThan(25);
    expect(second!.mu).toBeLessThan(25);
    expect(third).toEqual(second);
    expect(first!.ordinal).toBeCloseTo(first!.mu - 3 * first!.sigma, 10);
  });
  it("keep the order of the players given", () => {
    const [last, best] = rate([{ skill: initial, placement: 6 }, { skill: initial, placement: 2 }]);
    expect(best!.mu).toBeGreaterThan(last!.mu);
  });
});

describe("the ISO week (R85-06-00)", () => {
  it.each([
    ["2026-12-28T00:00:00.000Z", "2026-W53"],
    ["2027-01-03T23:59:59.999Z", "2026-W53"],
    ["2027-01-04T00:00:00.000Z", "2027-W01"],
    ["2024-12-30T12:00:00.000Z", "2025-W01"],
    ["2026-01-01T00:00:00.000Z", "2026-W01"],
  ])("%s is in %s", (at, name) => {
    const week = isoWeek(new Date(at));
    expect(week.name).toBe(name);
    expect(week.start.getUTCDay()).toBe(1);
    expect(week.end.getTime() - week.start.getTime()).toBe(7 * 86_400_000);
  });
});

describe("retries (RES-05)", () => {
  it("wait longer each time, end after 10 minutes, and then give up once", async () => {
    vi.useFakeTimers();
    const start = performance.now();
    const attempts: number[] = [];
    const giveUp = vi.fn();
    const queue = new RetryQueue();
    queue.add({ run: async () => void (attempts.push(performance.now() - start), await Promise.reject(new Error("down"))), giveUp });
    await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS - 1);
    expect(giveUp).not.toHaveBeenCalled();
    expect(attempts.slice(0, 5)).toEqual([0, 1, 3, 7, 15].map((n) => n * FIRST_DELAY_MS));
    expect(attempts.at(-1)! - attempts.at(-2)!).toBe(60_000);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(attempts.at(-1)).toBe(RETRY_WINDOW_MS);
    expect(giveUp).toHaveBeenCalledExactlyOnceWith(new Error("down"));
    expect(queue.size).toBe(0);
  });

  it("stop at the first success, and run only a few jobs at a time", async () => {
    vi.useFakeTimers();
    const queue = new RetryQueue();
    let [running, most, done] = [0, 0, 0];
    for (let i = 0; i < 6; i++) {
      let failures = 2;
      queue.add({
        run: async () => {
          most = Math.max(most, ++running);
          await new Promise((resolve) => setTimeout(resolve, 10));
          running--;
          if (failures-- > 0) throw new Error("not yet");
          done++;
        },
        giveUp: () => expect.unreachable(),
      });
    }
    expect(queue.size).toBe(6);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([most, done, queue.size]).toEqual([MAX_RUNNING, 6, 0]);
  });
});

describe("a result that can't be written (R80-16-00)", () => {
  it("is reported to Sentry in full and counted, after 10 minutes and not before", async () => {
    vi.useFakeTimers();
    const events: Sentry.ErrorEvent[] = [];
    Sentry.init({ dsn: "https://key@sentry.invalid/1", transport: () => ({ send: async () => ({}), flush: async () => true }), beforeSend: (event) => (events.push(scrubEvent(event, (text) => text.replaceAll("hunter2", "[secret]"))), null) });
    const down = { transaction: () => Promise.reject(new Error("no database, password hunter2")) } as unknown as Database;
    const recorder = new ResultRecorder(down, {} as Redis, createLogger({ level: "silent" }));
    const { room } = playing(["a", "b"], true);
    room.runUntil("ended");
    const before = resultWriteFailures();
    recorder.record(results[0]!);
    await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS - 1);
    expect([events.length, resultWriteFailures() - before]).toEqual([0, 0]);
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    await expect.poll(() => events.length).toBe(1);
    expect(resultWriteFailures() - before).toBe(1);
    expect(JSON.parse(events[0]!.extra!["result"] as string)).toEqual(JSON.parse(JSON.stringify(results[0])));
    expect(results[0]!.players).toHaveLength(6);
    expect(events[0]!.tags).toMatchObject({ matchId: results[0]!.id });
    expect(JSON.stringify(events[0])).not.toContain("hunter2");
    await Sentry.close(0);
  });
});
