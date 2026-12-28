import { ServerError } from "@colyseus/core";
import { CORE_MODE, PROTOCOL_MISMATCH_CODE, PROTOCOL_VERSION, arenaJoinOptions, type InputMsg } from "@pragyan0000/arena-protocol";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/logger.js";
import { INVALID_JOIN_OPTIONS_CODE, checkJoinOptions } from "../src/rooms/ArenaMatchRoom.js";
import { InputQueue } from "../src/rooms/InputQueue.js";

const input = (seq: number): InputMsg => ({ seq, move: { x: 1, y: 0 }, aim: 0, actions: 0, viewTick: 0 });

function rejection(options: unknown): ServerError {
  try {
    checkJoinOptions(options);
  } catch (error) {
    return error as ServerError;
  }
  throw new Error("expected checkJoinOptions to throw");
}

describe("checkJoinOptions (S1-T10)", () => {
  it("admits this protocol version with a valid mode", () => {
    expect(checkJoinOptions(arenaJoinOptions())).toEqual({ protocolVersion: PROTOCOL_VERSION, mode: CORE_MODE });
  });

  it.each([
    ["another version", { protocolVersion: PROTOCOL_VERSION + 1, mode: CORE_MODE }],
    ["a version sent as a string", { protocolVersion: String(PROTOCOL_VERSION), mode: CORE_MODE }],
    ["no version", { mode: CORE_MODE }],
    ["no options", undefined],
    ["options that are not an object", "arena"],
  ])("tells a client with %s to refresh", (_case, options) => {
    const error = rejection(options);
    expect(error).toBeInstanceOf(ServerError);
    expect(error.code).toBe(PROTOCOL_MISMATCH_CODE);
    expect(error.message).toMatch(/refresh the page/);
  });

  it("checks the version before anything else, so an old client is always told to refresh", () => {
    expect(rejection({ protocolVersion: 0, mode: "???", legacy: true }).code).toBe(PROTOCOL_MISMATCH_CODE);
  });

  it("rejects a valid version with a bad mode or an unknown field, naming the problem", () => {
    const badMode = rejection({ protocolVersion: PROTOCOL_VERSION, mode: "Free For All" });
    expect(badMode.code).toBe(INVALID_JOIN_OPTIONS_CODE);
    expect(badMode.message).toMatch(/mode/);
    // The rewind limit's INTERP_DELAY is the server's setting (R40-01-00).
    expect(rejection({ ...arenaJoinOptions(), interpDelayMs: 10_000 }).code).toBe(INVALID_JOIN_OPTIONS_CODE);
    const extra = rejection({ ...arenaJoinOptions(), x: 10 });
    expect(extra.code).toBe(INVALID_JOIN_OPTIONS_CODE);
    expect(extra.message).toMatch(/x/);
  });
});

describe("InputQueue (SRS §7.2, R85-05)", () => {
  it("hands inputs out oldest first", () => {
    const queue = new InputQueue(10);
    for (const seq of [1, 2, 3]) expect(queue.push(input(seq))).toBe("queued");
    expect([queue.next()?.seq, queue.next()?.seq, queue.next()?.seq, queue.next()]).toEqual([1, 2, 3, undefined]);
  });

  it("drops and counts inputs beyond the limit", () => {
    const queue = new InputQueue(10);
    const results = Array.from({ length: 15 }, (_, i) => queue.push(input(i + 1)));
    expect(results.filter((r) => r === "queued")).toHaveLength(10);
    expect(results.slice(10)).toEqual(["full", "full", "full", "full", "full"]);
    expect(queue.size).toBe(10);
    expect(queue.dropped).toEqual({ stale: 0, full: 5 });
  });

  it("drops and counts duplicate or out-of-order seqs", () => {
    const queue = new InputQueue(10);
    queue.push(input(5));
    expect(queue.push(input(5))).toBe("stale");
    expect(queue.push(input(3))).toBe("stale");
    expect(queue.push(input(6))).toBe("queued");
    expect(queue.dropped).toEqual({ stale: 2, full: 0 });
  });

  it("accepts seq 0 as the first input", () => {
    expect(new InputQueue(1).push(input(0))).toBe("queued");
  });
});

describe("structured logger (OBS-01)", () => {
  it("writes one JSON object per line with level, time, service and release", () => {
    const lines: string[] = [];
    const log = createLogger({ release: "abc123" }, { write: (line: string) => void lines.push(line) });
    log.child({ roomId: "r1", matchId: null }).info({ sessionId: "s1", userId: null }, "player joined");
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]!);
    expect(line).toMatchObject({
      level: "info",
      service: "game-server",
      release: "abc123",
      roomId: "r1",
      matchId: null,
      sessionId: "s1",
      userId: null,
      msg: "player joined",
    });
    expect(new Date(line.time).toISOString()).toBe(line.time);
  });

  it("drops lines below the configured level", () => {
    const lines: string[] = [];
    const log = createLogger({ level: "warn" }, { write: (line: string) => void lines.push(line) });
    log.info("hidden");
    log.warn("shown");
    expect(lines.map((l) => JSON.parse(l).msg)).toEqual(["shown"]);
  });
});
