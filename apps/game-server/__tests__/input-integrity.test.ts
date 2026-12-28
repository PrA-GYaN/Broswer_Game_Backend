/**
 * Sprint 2 rules with simulated ticks and time: credits, overflow, rate, RTT,
 * and the speed-hack test (S2-T11). No network and no real clock, so long runs
 * are exact and fast. The same rules over real sockets are in
 * arena.integration.test.ts and connection.integration.test.ts.
 */
import type * as Crypto from "node:crypto";
import { ARENA_WIDTH, PLAYER_SPEED, TICK_RATE } from "@pragyan0000/arena-game-core";
import type { InputMsg } from "@pragyan0000/arena-protocol";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { INPUT_QUEUE_LIMIT, MAX_BANKED_CREDITS, OVERFLOW_GAP_TICKS, OVERFLOW_KICK_TICKS } from "../src/rooms/ArenaMatchRoom.js";
import { InputCredits } from "../src/rooms/InputCredits.js";
import { InputQueue } from "../src/rooms/InputQueue.js";
import { MessageRate } from "../src/rooms/MessageRate.js";
import { OverflowTimer } from "../src/rooms/OverflowTimer.js";
import { MAX_PENDING_PINGS, RTT_EWMA_WEIGHT, RttTracker } from "../src/rooms/RttTracker.js";
import { SimulatedRoom, countsDuring } from "./simulated-room.js";

// Every simulated room gets the same seed, so runs can be compared.
vi.mock("node:crypto", async (original) => ({ ...(await original<typeof Crypto>()), randomInt: () => 42 }));

beforeAll(() => setRootLogger(createLogger({}, { write: () => undefined })));

const input = (seq: number, x: -1 | 0 | 1 = 1): InputMsg => ({ seq, move: { x, y: 0 }, aim: 0, actions: 0, viewTick: 0 });

describe("InputCredits (S2-T01)", () => {
  it("earns 1 per tick, banks at most the limit and spends 1 at a time", () => {
    const credits = new InputCredits(6);
    expect(credits.spend()).toBe(false);
    for (let i = 0; i < 1000; i++) {
      credits.earn();
      credits.settle();
    }
    expect(credits.banked).toBe(6); // however long the player was idle (R85-02)
    expect(Array.from({ length: 7 }, () => credits.spend())).toEqual([true, true, true, true, true, true, false]);
  });
});

describe("InputQueue after a disconnect (S2-T09)", () => {
  it("discards queued inputs and accepts their seqs again, but nothing already applied", () => {
    const queue = new InputQueue(10);
    for (const seq of [1, 2, 3, 4]) queue.push(input(seq));
    queue.next();
    queue.next();
    queue.discard();
    expect(queue.size).toBe(0);
    expect(queue.push(input(2))).toBe("stale");
    expect(queue.push(input(3))).toBe("queued");
  });

  it("still accepts seq 0 if nothing was ever applied", () => {
    const queue = new InputQueue(10);
    queue.push(input(5));
    queue.discard();
    expect(queue.push(input(0))).toBe("queued");
  });
});

describe("OverflowTimer (S2-T03)", () => {
  const run = (timer: OverflowTimer, drops: boolean[]) => drops.findIndex((dropped) => timer.update(dropped)) + 1;

  it("fires once drops have gone on for longer than the limit, not at it", () => {
    expect(run(new OverflowTimer(60, 6), Array(200).fill(true))).toBe(62); // first drop at tick 1, so 61 ticks later
  });

  it("is not fooled by gaps up to the allowed length (R85-04)", () => {
    const drops = Array.from({ length: 200 }, (_, i) => i % 6 === 0);
    expect(run(new OverflowTimer(60, 6), drops)).toBeGreaterThan(60);
  });

  it("starts again after a longer gap", () => {
    const burst = [...Array(60).fill(true), ...Array(6).fill(false)];
    expect(run(new OverflowTimer(60, 6), [...burst, ...burst, ...burst])).toBe(0);
  });
});

describe("MessageRate (S2-T08)", () => {
  /** How many of `count` messages sent at `nowMs` are accepted. */
  const send = (rate: MessageRate, count: number, nowMs: number) => Array.from({ length: count }, () => rate.accept(nowMs)).filter(Boolean).length;

  it("allows exactly the limit in one second and refuses the next message", () => {
    const rate = new MessageRate(60);
    for (let i = 0; i < 60; i++) expect(rate.accept(5000 + i)).toBe(true);
    expect(rate.accept(5999.9)).toBe(false);
  });

  it("stops counting a message once it is one second old", () => {
    const rate = new MessageRate(60);
    expect(send(rate, 1, 5000)).toBe(1);
    expect(send(rate, 59, 5500)).toBe(59);
    // Only the message from 5000 has expired, so there is room for one.
    expect(send(rate, 2, 6000)).toBe(1);
  });

  it("has no window boundary that a burst can straddle", () => {
    const rate = new MessageRate(60);
    expect(send(rate, 1, 0)).toBe(1);
    expect(send(rate, 59, 900)).toBe(59);
    expect(send(rate, 60, 1030)).toBe(1);
  });

  it("never refuses a steady 60 messages per second", () => {
    const rate = new MessageRate(60);
    for (let i = 0; i < 600; i++) expect(rate.accept(Math.ceil((i * 1000) / 60))).toBe(true);
  });
});

describe("RttTracker (S2-T06)", () => {
  it("has no value until the first pong, then smooths with an EWMA", () => {
    const rtt = new RttTracker();
    const a = rtt.ping(1000);
    expect(rtt.smoothedMs).toBeUndefined();
    expect(rtt.pong(a, 1100)).toBe(true);
    expect(rtt.smoothedMs).toBe(100);
    rtt.pong(rtt.ping(2000), 2180);
    expect(rtt.smoothedMs).toBe(100 + RTT_EWMA_WEIGHT * 80);
  });

  it("ignores duplicate, unknown and unsolicited pongs (R85-07)", () => {
    const rtt = new RttTracker();
    expect(rtt.pong(0, 50)).toBe(false);
    const id = rtt.ping(1000);
    rtt.pong(id, 1040);
    expect(rtt.pong(id, 9000)).toBe(false);
    expect(rtt.pong(12345, 9000)).toBe(false);
    expect(rtt.smoothedMs).toBe(40);
  });

  it("forgets old unanswered pings, and everything on reset", () => {
    const rtt = new RttTracker();
    const first = rtt.ping(0);
    for (let i = 1; i <= MAX_PENDING_PINGS; i++) rtt.ping(i);
    expect(rtt.pong(first, 100)).toBe(false);
    const waiting = rtt.ping(200);
    rtt.pong(waiting, 210);
    const lost = rtt.ping(300);
    rtt.reset();
    expect(rtt.smoothedMs).toBeUndefined();
    expect(rtt.pong(lost, 400)).toBe(false);
  });
});

/**
 * Plays `ticks` ticks of a client that sends `perTick(tick)` inputs before each
 * tick, always moving at full speed and turning back near the side walls.
 * Returns the distance travelled and the inputs applied in each tick.
 */
function play(ticks: number, perTick: (tick: number) => number) {
  const room = SimulatedRoom.practice();
  room.removeOnKick = false; // a kick would cut the run short (R90-01)
  const player = room.join("p");
  let seq = 0;
  let direction: 1 | -1 = player.state.x < ARENA_WIDTH / 2 ? 1 : -1;
  let distance = 0;
  const steps: number[] = [];
  for (let tick = 0; tick < ticks; tick++) {
    // Up to 10 queued inputs still carry the old direction, so turn well before the wall.
    if (player.state.x > ARENA_WIDTH - 300) direction = -1;
    else if (player.state.x < 300) direction = 1;
    for (let i = 0; i < perTick(tick); i++) player.send(input(++seq, direction));
    const x = player.state.x;
    room.runTick();
    const moved = Math.abs(player.state.x - x);
    distance += moved;
    steps.push(Math.round(moved / PLAYER_SPEED));
  }
  return { room, player, seq, distance, steps };
}

describe("speed-hack test (S2-T11, M2)", () => {
  const MINUTE = 60 * TICK_RATE;
  const allowance = MAX_BANKED_CREDITS * PLAYER_SPEED;

  it("a client sending 60 inputs/s covers no more distance in a minute than one sending 30 inputs/s", () => {
    const honest = play(MINUTE, () => 1);
    const cheat = play(MINUTE, () => 2);
    expect(honest.distance).toBeCloseTo(MINUTE * PLAYER_SPEED, 6);
    expect(cheat.distance).toBeGreaterThan(honest.distance * 0.95); // it did run at full speed
    expect(cheat.distance).toBeLessThanOrEqual(honest.distance + 1e-6);
  });

  it("saving up credits first gains at most the banked allowance", () => {
    const cheat = play(MINUTE, (tick) => (tick < 30 ? 0 : 10));
    expect(cheat.distance).toBeLessThanOrEqual((MINUTE - 30) * PLAYER_SPEED + allowance + 1e-6);
  });

  it("never applies more than N + 6 inputs in any run of N ticks, nor 2 in one tick", () => {
    // Pauses and floods in turn: the best a client can do with the bank.
    const { steps } = play(MINUTE, (tick) => (tick % 40 < 10 ? 0 : 5));
    expect(Math.max(...steps)).toBe(2);
    let mostOverN = 0;
    for (let from = 0; from < steps.length; from++) {
      let applied = 0;
      for (let to = from; to < steps.length; to++) {
        applied += steps[to]!;
        mostOverN = Math.max(mostOverN, applied - (to - from + 1));
      }
    }
    expect(mostOverN).toBeLessThanOrEqual(MAX_BANKED_CREDITS);
    expect(mostOverN).toBeGreaterThan(0); // the run did use the bank
  });

  it("sent at that rate, the flood is kicked just after 2 s of overflow", () => {
    const room = SimulatedRoom.practice();
    const player = room.join("p");
    let seq = 0;
    let ticks = 0;
    let firstDrop = 0;
    while (room.kicks.length === 0 && ticks < 300) {
      ticks++;
      const { queue_full } = countsDuring(() => {
        for (let i = 0; i < 2; i++) player.send(input(++seq));
      });
      if (queue_full && !firstDrop) firstDrop = ticks;
      room.runTick();
    }
    expect(room.kicks).toEqual(["queue_overflow"]);
    expect(ticks - firstDrop).toBeGreaterThan(OVERFLOW_KICK_TICKS);
    expect(ticks - firstDrop).toBeLessThanOrEqual(OVERFLOW_KICK_TICKS + OVERFLOW_GAP_TICKS);
    expect(room.state.players.size).toBe(0);
  });
});

describe("processing inputs (S2-T02, S2-T05)", () => {
  it("catches up after a 200 ms stall, at most 2 inputs per tick, at the honest average speed", () => {
    // Nothing arrives for 6 ticks, then the 6 delayed inputs come with the next one.
    const stalled = play(300, (tick) => (tick >= 100 && tick < 106 ? 0 : tick === 106 ? 7 : 1));
    expect(stalled.steps.slice(100, 106)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(stalled.steps.slice(106, 112)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(Math.max(...stalled.steps)).toBe(2);
    expect(stalled.player.state.lastProcessedSeq).toBe(stalled.seq); // fully caught up
    expect(stalled.distance).toBeCloseTo(300 * PLAYER_SPEED, 6);
    expect(stalled.room.kicks).toEqual([]);
  });

  it("applies a burst in seq order, 2 per tick, and lastProcessedSeq follows the highest applied (R85-01)", () => {
    const room = SimulatedRoom.practice();
    const player = room.join("p");
    for (let i = 0; i < 20; i++) room.runTick(); // fill the bank
    for (const seq of [3, 4, 9, 10, 11]) player.send(input(seq)); // gaps are fine
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      room.runTick();
      seen.push(player.state.lastProcessedSeq);
    }
    expect(seen).toEqual([4, 10, 11, 11]);
  });

  it("spends no credit on stale inputs (R85-03)", () => {
    const room = SimulatedRoom.practice();
    const player = room.join("p");
    player.send(input(5));
    room.runTick();
    for (let i = 0; i < 6; i++) room.runTick();
    for (const seq of [5, 4, 1]) player.send(input(seq));
    room.runTick();
    expect(player.state.lastProcessedSeq).toBe(5);
    for (let seq = 6; seq <= 11; seq++) player.send(input(seq));
    for (let i = 0; i < 3; i++) room.runTick();
    expect(player.state.lastProcessedSeq).toBe(11);
  });

  it("gives the same positions whatever order the players' messages arrived in (R40-05)", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const run = (order: string[]) => {
      const room = SimulatedRoom.practice();
      const players = new Map(ids.map((id) => [id, room.join(id)]));
      for (let i = 0; i < 6; i++) room.runTick();
      // Everyone runs to the centre and collides there, often 2 inputs per tick.
      let seq = 0;
      for (let round = 0; round < 100; round++) {
        const moves = new Map(ids.map((id) => [id, players.get(id)!.state.x < ARENA_WIDTH / 2 ? (1 as const) : (-1 as const)]));
        const ys = new Map(ids.map((id) => [id, players.get(id)!.state.y < 450 ? (1 as const) : (-1 as const)]));
        for (const id of order) {
          for (const n of [1, 2]) players.get(id)!.send({ ...input(seq + n), move: { x: moves.get(id)!, y: ys.get(id)! } });
        }
        seq += 2;
        room.runTick();
        room.runTick();
      }
      return room.state.toJSON();
    };
    expect(run([...ids].reverse())).toEqual(run(ids));
  });
});

describe("rejection counts (S2-T03, S2-T07)", () => {
  it("drops and counts inputs beyond the queue cap, without a kick for a short overflow", () => {
    const room = SimulatedRoom.practice();
    const player = room.join("p");
    const counts = countsDuring(() => {
      for (let seq = 1; seq <= INPUT_QUEUE_LIMIT + 5; seq++) player.send(input(seq));
    });
    expect(counts).toEqual({ schema: 0, budget: 0, queue_full: 5, rate_limit: 0, cooldown: 0, dead: 0 });
    for (let i = 0; i < 100; i++) room.runTick();
    expect(player.state.lastProcessedSeq).toBe(INPUT_QUEUE_LIMIT);
    expect(room.kicks).toEqual([]);
  });

  it("counts budget once per tick in which inputs wait for a credit, and keeps those inputs", () => {
    const room = SimulatedRoom.practice();
    const player = room.join("p");
    const counts = countsDuring(() => {
      for (let seq = 1; seq <= 4; seq++) player.send(input(seq));
      for (let i = 0; i < 4; i++) room.runTick(); // 1 credit per tick, none banked: 3 ticks end with inputs waiting
    });
    expect(counts.budget).toBe(3);
    expect(player.state.lastProcessedSeq).toBe(4);
  });
});
