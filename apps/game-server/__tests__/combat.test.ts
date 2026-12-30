/**
 * Sprint 3 on the server: which actions are refused and counted, position
 * history, the rewind limit, and lag-compensated shots in the real room, driven
 * tick by tick. The rules themselves are tested in game-core's combat.test.ts.
 */
import type * as Crypto from "node:crypto";
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_RELOAD,
  ACTION_SHIELD,
  DASH_COOLDOWN_TICKS,
  DASH_SPEED,
  FIRE_INTERVAL_TICKS,
  LASER_DAMAGE,
  MAX_HP,
  PLAYER_SPEED,
  SHIELD_TICKS,
  type Hitbox,
} from "@pragyan0000/arena-game-core";
import { Action, arenaStateSchema, inputMsgSchema, type InputMsg } from "@pragyan0000/arena-protocol";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { HISTORY_TICKS, PositionHistory } from "../src/rooms/PositionHistory.js";
import { MAX_REWIND_MS, maxRewindTicks, rewindTicks } from "../src/rooms/rewind.js";
import { SimulatedRoom, countsDuring } from "./simulated-room.js";

vi.mock("node:crypto", async (original) => ({ ...(await original<typeof Crypto>()), randomInt: () => 42 }));

beforeAll(() => setRootLogger(createLogger({}, { write: () => undefined })));

const INTERP = 120;
const KILL_SHOTS = Math.ceil(MAX_HP / LASER_DAMAGE);

describe("the rewind limit (S3-T07)", () => {
  it.each([
    ["no RTT yet counts as 0 (R85-04): 3.6 + 2 ticks", undefined, INTERP, 5],
    ["RTT 0", 0, INTERP, 5],
    ["RTT 80: exactly 6 + 2 ticks", 80, INTERP, 8],
    ["just under a whole tick rounds down", 79.9, INTERP, 7],
    ["RTT 150 is capped at 300 ms", 150, INTERP, 9],
    ["a huge RTT is capped at 300 ms", 60_000, INTERP, 9],
    ["a longer INTERP_DELAY raises the limit", 0, 200, 8],
    ["no INTERP_DELAY leaves the RTT and 2 ticks", 100, 0, 5],
  ])("%s", (_case, rtt, interp, ticks) => {
    expect(maxRewindTicks(rtt, interp)).toBe(ticks);
  });

  it("never exceeds 300 ms or RTT + INTERP_DELAY + 2 ticks", () => {
    for (let rtt = 0; rtt < 400; rtt += 0.7) {
      const ms = (maxRewindTicks(rtt, INTERP) * 1000) / 30;
      expect(ms).toBeLessThanOrEqual(Math.min(MAX_REWIND_MS, rtt + INTERP + 2000 / 30) + 1e-9);
    }
  });

  it("clamps currentTick - viewTick to between 0 and the limit (R85-01)", () => {
    expect(rewindTicks(100, 97, 150, INTERP)).toBe(3);
    expect(rewindTicks(100, 91, 150, INTERP)).toBe(9);
    expect(rewindTicks(100, 90, 150, INTERP)).toBe(9);
    expect(rewindTicks(100, 0, 150, INTERP)).toBe(9);
    expect(rewindTicks(100, 100, 150, INTERP)).toBe(0);
    expect(rewindTicks(100, 101, 150, INTERP)).toBe(0);
    expect(rewindTicks(100, 0xffff_ffff, 150, INTERP)).toBe(0);
  });
});

describe("PositionHistory (S3-T05)", () => {
  const at = (x: number): Hitbox[] => [{ id: "a", x, y: 0, radius: 20 }];

  it("keeps the last 12 ticks and forgets older ones", () => {
    const history = new PositionHistory<readonly Hitbox[]>();
    expect(history.at(5)).toBeUndefined();
    for (let tick = 1; tick <= 100; tick++) history.record(tick, at(tick));
    expect(HISTORY_TICKS).toBe(12);
    expect(history.size).toBe(12);
    expect(history.at(100)).toEqual(at(100));
    expect(history.at(89)).toEqual(at(89));
    expect(history.at(3)).toEqual(at(89)); // too old: the oldest it has (R85-01, R85-02)
  });

  it("covers the longest rewind", () => {
    expect(maxRewindTicks(1e6, 1e6)).toBeLessThan(HISTORY_TICKS);
  });
});

/** Players in the simulated room who can be walked into position and made to fire. */
function setup(ids: string[], options: { interpDelayMs?: number } = {}) {
  const room = SimulatedRoom.practice(options);
  const players = new Map(ids.map((id) => [id, { ...room.join(id), seq: 0 }]));
  const get = (id: string) => players.get(id)!;
  const send = (id: string, extra: Partial<InputMsg> = {}) =>
    get(id).send({ seq: ++get(id).seq, move: { x: 0, y: 0 }, aim: 0, actions: 0, viewTick: room.state.serverTick + 1, ...extra });
  const walk = (places: Record<string, { x?: number; y?: number }>) => {
    const toward = (d = 0) => (Math.abs(d) <= PLAYER_SPEED / 2 ? 0 : d > 0 ? 1 : -1);
    for (let i = 0; i < 400; i++) {
      let moving = false;
      for (const [id, { x, y }] of Object.entries(places)) {
        const { state } = get(id);
        const move: InputMsg["move"] = { x: toward(x && x - state.x), y: toward(y && y - state.y) };
        if (move.x || move.y) {
          moving = true;
          send(id, { move });
        }
      }
      if (!moving) return;
      room.runTick();
    }
    throw new Error("players never reached their places");
  };
  /** Walks everyone to within half a step of their place, by way of a lane of their own so that nobody blocks anybody. */
  const place = (places: Record<string, [x: number, y: number]>) => {
    const each = (to: (x: number, y: number, lane: number) => { x?: number; y?: number }) =>
      walk(Object.fromEntries(Object.entries(places).map(([id, [x, y]], i) => [id, to(x, y, 100 + 200 * i)])));
    each((_x, _y, y) => ({ y }));
    each((x) => ({ x }));
    each((_x, y) => ({ y }));
  };
  const pos = (id: string) => ({ x: get(id).state.x, y: get(id).state.y });
  const aimAt = (id: string, to: { x: number; y: number }) => Math.atan2(to.y - pos(id).y, to.x - pos(id).x);
  const hp = (id: string) => get(id).state.hp;
  const idle = (ticks: number) => {
    for (let i = 0; i < ticks; i++) room.runTick();
  };
  /** Fires now at a place, and runs the tick that resolves the shot. */
  const fire = (id: string, to: { x: number; y: number }, extra: Partial<InputMsg> = {}) => {
    send(id, { actions: ACTION_FIRE, aim: aimAt(id, to), ...extra });
    room.runTick();
  };
  const kill = (shooter: string, victim: string) => {
    for (let i = 0; i < KILL_SHOTS; i++) {
      fire(shooter, pos(victim));
      idle(FIRE_INTERVAL_TICKS);
    }
    expect(get(victim).state).toMatchObject({ hp: 0, alive: false });
  };
  return { room, get, send, place, pos, aimAt, hp, idle, fire, kill };
}

/**
 * "s" stands still while "t" runs down past them, 200 units away. Returns where
 * t was at the end of each tick. After `ticks` ticks t has gone far enough that
 * a shot at one of those places can't also hit where t is now.
 */
function runner(ticks: number, options: { interpDelayMs?: number; rtt?: number } = {}) {
  const game = setup(["s", "t"], options);
  game.place({ s: [600, 450], t: [800, 350] });
  game.idle(HISTORY_TICKS);
  if (options.rtt !== undefined) game.room.rtt.set("s", options.rtt);
  const track = new Map<number, { x: number; y: number }>();
  for (let i = 0; i < ticks; i++) {
    game.send("t", { move: { x: 0, y: 1 } });
    game.room.runTick();
    track.set(game.room.state.serverTick, game.pos("t"));
  }
  return { ...game, track, now: game.room.state.serverTick };
}

describe("lag-compensated shots (S3-T08)", () => {
  it("hits where the target was at viewTick, though they have moved on since (S3 AC1)", () => {
    const { track, now, fire, hp, pos } = runner(12, { rtt: 200 });
    const viewTick = now - 6;
    expect(pos("t").y - track.get(viewTick)!.y).toBeCloseTo(6 * PLAYER_SPEED, 9);
    fire("s", track.get(viewTick)!, { viewTick }); // resolved at now + 1, so rewound 7 ticks
    expect(hp("t")).toBe(MAX_HP - LASER_DAMAGE);
  });

  it("misses that same place without the rewind, and misses the live target with it", () => {
    const past = runner(12, { rtt: 200 });
    past.fire("s", past.track.get(past.now - 6)!, { viewTick: past.now + 1 });
    expect(past.hp("t")).toBe(MAX_HP);

    const live = runner(12, { rtt: 200 });
    live.fire("s", live.pos("t"), { viewTick: live.now - 6 });
    expect(live.hp("t")).toBe(MAX_HP);
  });

  it.each([
    ["RTT 200: 9 ticks", { rtt: 200 }, 9],
    ["RTT 200000: still 9 ticks", { rtt: 200_000 }, 9],
    ["no RTT: 5 ticks", {}, 5],
    ["no RTT, INTERP_DELAY 200: 8 ticks", { interpDelayMs: 200 }, 8],
    ["no RTT, INTERP_DELAY 0: 2 ticks", { interpDelayMs: 0 }, 2],
  ])("clamps a viewTick that is too old to the limit (S3 AC2). %s", (_case, options, limit) => {
    for (const age of ["one tick too old", "ancient"]) {
      const game = runner(14, options);
      const oldest = game.now + 1 - limit;
      game.fire("s", game.track.get(oldest)!, { viewTick: age === "ancient" ? 0 : oldest - 1 });
      expect(game.hp("t")).toBe(MAX_HP - LASER_DAMAGE);
    }
    // The place where the target was 3 ticks before the limit is out of reach.
    const game = runner(14, options);
    game.fire("s", game.track.get(game.now + 1 - limit - 3)!, { viewTick: game.now + 1 - limit - 3 });
    expect(game.hp("t")).toBe(MAX_HP);
  });

  it("uses the live positions for a viewTick in the future (S3 AC2)", () => {
    for (const ahead of [1, 2, 1000]) {
      const { now, fire, pos, hp } = runner(12, { rtt: 200 });
      fire("s", pos("t"), { viewTick: now + ahead });
      expect(hp("t")).toBe(MAX_HP - LASER_DAMAGE);
    }
  });

  it("a rewind of 0 includes this tick's movement, and a rewind of 1 is the tick before (R95-04)", () => {
    const at = (rewind: number) => {
      const { room, place, send, hp, pos, get, idle, aimAt } = setup(["s", "t"]);
      place({ s: [600, 450], t: [800, 450] });
      idle(DASH_COOLDOWN_TICKS);
      // t dashes across the line of fire in the very tick of the shot: 30 units, more than their radius.
      const aim = aimAt("s", pos("t"));
      send("t", { actions: ACTION_DASH, move: { x: 0, y: 1 } });
      send("s", { actions: ACTION_FIRE, aim, viewTick: room.state.serverTick + 1 - rewind });
      room.runTick();
      expect(get("t").state.vy).toBe(DASH_SPEED);
      return hp("t");
    };
    expect(at(0)).toBe(MAX_HP);
    expect(at(1)).toBe(MAX_HP - LASER_DAMAGE);
  });

  it("changes nothing but the target's HP (S3 AC3)", () => {
    const plain = runner(12, { rtt: 200 });
    const shot = runner(12, { rtt: 200 });
    const viewTick = shot.now - 6;
    const aim = shot.aimAt("s", shot.track.get(viewTick)!);
    plain.send("s", { aim, viewTick });
    shot.send("s", { aim, viewTick, actions: ACTION_FIRE });
    plain.room.runTick();
    shot.room.runTick();
    const expected = plain.room.state.toJSON() as { players: Record<string, Record<string, unknown>> };
    expected.players["t"]!["hp"] = MAX_HP - LASER_DAMAGE;
    expected.players["s"]!["fireReadyAt"] = shot.now + 1 + FIRE_INTERVAL_TICKS;
    expect(shot.room.state.toJSON()).toEqual(expected);
    expect(arenaStateSchema.safeParse(shot.room.state.toJSON()).success).toBe(true);
  });

  it("judges a shot that waited in the queue when it is applied, clamped like any other (R85-12)", () => {
    const shoot = (at: "viewTick" | "limit") => {
      const game = runner(14); // t stops here, and the limit without an RTT is 5 ticks
      const viewTick = game.now - 5;
      for (let i = 0; i < 9; i++) game.send("s");
      const target = at === "viewTick" ? game.track.get(viewTick)! : game.pos("t");
      game.send("s", { actions: ACTION_FIRE, aim: game.aimAt("s", target), viewTick });
      while (game.get("s").state.lastProcessedSeq !== game.get("s").seq) game.room.runTick();
      expect(game.room.state.serverTick - game.now).toBeGreaterThanOrEqual(5); // it did wait
      return game.hp("t");
    };
    expect(shoot("viewTick")).toBe(MAX_HP);
    expect(shoot("limit")).toBe(MAX_HP - LASER_DAMAGE);
  });
});

describe("who can be hit (R85)", () => {
  it("only the nearest player along the ray, and never the shooter", () => {
    const { place, fire, pos, hp, idle } = setup(["s", "near", "far"]);
    place({ s: [600, 450], near: [700, 450], far: [800, 450] });
    idle(HISTORY_TICKS);
    fire("s", pos("near"));
    expect([hp("s"), hp("near"), hp("far")]).toEqual([MAX_HP, MAX_HP - LASER_DAMAGE, MAX_HP]);
  });

  it("not a player who has died since viewTick: they take no damage and don't block the ray", () => {
    const { room, place, kill, fire, pos, hp } = setup(["s", "near", "far"]);
    place({ s: [600, 450], near: [700, 450], far: [800, 450] });
    kill("s", "near");
    fire("s", pos("far"), { viewTick: room.state.serverTick - 3 });
    expect(hp("near")).toBe(0);
    expect(hp("far")).toBe(MAX_HP - LASER_DAMAGE);
  });

  it("not a player who has left", () => {
    const { room, get, place, fire, pos, hp, idle } = setup(["s", "gone", "far"]);
    place({ s: [600, 450], gone: [700, 450], far: [800, 450] });
    idle(HISTORY_TICKS);
    room.onLeave(get("gone").client);
    fire("s", pos("far"), { viewTick: room.state.serverTick - 3 });
    expect(hp("far")).toBe(MAX_HP - LASER_DAMAGE); // the recorded "gone" was not in the way
  });

  it("not a player who had not joined yet at viewTick (R85-03)", () => {
    // Where a player spawns depends only on the seed, the tick and the joins, so a first run tells.
    const JOIN_TICK = 300;
    const spawn = (near?: { x: number; y: number }) => {
      const game = setup(["s"]);
      if (near) game.place({ s: [near.x > 800 ? near.x - 150 : near.x + 150, near.y] });
      game.idle(JOIN_TICK - game.room.state.serverTick);
      expect(game.room.state.serverTick).toBe(JOIN_TICK);
      const { state } = game.room.join("t");
      return { ...game, target: state };
    };
    const { x, y } = spawn().target;
    const shootAt = (viewTick: number) => {
      const { target, fire } = spawn({ x, y });
      expect([target.x, target.y]).toEqual([x, y]);
      fire("s", { x, y }, { viewTick });
      return target.hp;
    };
    expect(shootAt(JOIN_TICK - 2)).toBe(MAX_HP);
    expect(shootAt(JOIN_TICK + 1)).toBe(MAX_HP - LASER_DAMAGE);
  });

  it("a shielded player takes nothing, judged by their shield now and not at viewTick", () => {
    const { room, place, send, fire, pos, hp, idle } = setup(["s", "t"]);
    place({ s: [600, 450], t: [800, 450] });
    idle(HISTORY_TICKS);
    send("t", { actions: ACTION_SHIELD });
    fire("s", pos("t"), { viewTick: room.state.serverTick - 4 }); // the shield went up in this very tick
    expect(hp("t")).toBe(MAX_HP);
    idle(SHIELD_TICKS);
    fire("s", pos("t"));
    expect(hp("t")).toBe(MAX_HP - LASER_DAMAGE);
  });

  it("a disconnected player whose slot is held (R85-10)", () => {
    const { room, get, place, fire, pos, hp, idle } = setup(["s", "t"]);
    place({ s: [600, 450], t: [800, 450] });
    idle(HISTORY_TICKS);
    room.allowReconnection = (() => Promise.reject(new Error("not back in time"))) as unknown as typeof room.allowReconnection;
    room.onDrop(get("t").client);
    fire("s", pos("t"));
    expect(hp("t")).toBe(MAX_HP - LASER_DAMAGE);
  });

  it("in a duel to the death in one tick, only the lower player id fires, whoever's message came first (R85-06)", () => {
    for (const order of [["a", "b"], ["b", "a"]] as const) {
      const { room, place, send, aimAt, pos, hp, idle } = setup(["a", "b"]);
      place({ a: [600, 450], b: [800, 450] });
      const both = () => {
        for (const id of order) send(id, { actions: ACTION_FIRE, aim: aimAt(id, pos(id === "a" ? "b" : "a")) });
        room.runTick();
      };
      for (let i = 1; i < KILL_SHOTS; i++) {
        both();
        idle(FIRE_INTERVAL_TICKS);
      }
      expect([hp("a"), hp("b")]).toEqual([MAX_HP - LASER_DAMAGE * (KILL_SHOTS - 1), MAX_HP - LASER_DAMAGE * (KILL_SHOTS - 1)]);
      both();
      expect([hp("a"), hp("b")]).toEqual([MAX_HP - LASER_DAMAGE * (KILL_SHOTS - 1), 0]);
    }
  });

  it("works from the first tick of a room, with little or no history (R85-02)", () => {
    const { room, send, get } = setup(["s", "t"]);
    for (let i = 0; i < 3 * FIRE_INTERVAL_TICKS; i++) {
      send("s", { actions: ACTION_FIRE, viewTick: 0 });
      room.runTick();
    }
    expect(get("s").state.lastProcessedSeq).toBe(3 * FIRE_INTERVAL_TICKS);
  });
});

describe("refused actions (S3-T04)", () => {
  it("counts FIRE, DASH and SHIELD under cooldown, one per action, also for two inputs in one tick (S3 AC4)", () => {
    const { room, send, idle, get } = setup(["p"]);
    idle(6); // saves up credits, so both inputs run in one tick
    const all = ACTION_FIRE | ACTION_DASH | ACTION_SHIELD;
    const counts = countsDuring(() => {
      send("p", { actions: all });
      send("p", { actions: all });
      room.runTick();
    });
    expect(get("p").state.lastProcessedSeq).toBe(2);
    expect(counts).toMatchObject({ cooldown: 3, dead: 0 });
  });

  it("holding FIRE shoots at the fire rate and no faster, whatever credits are saved up", () => {
    const { room, send, idle, place, hp } = setup(["s", "t"]);
    place({ s: [600, 450], t: [800, 450] });
    idle(20);
    let hits = 0;
    const ticks = 3 * FIRE_INTERVAL_TICKS;
    const counts = countsDuring(() => {
      for (let i = 0; i < ticks; i++) {
        const before = hp("t");
        for (let n = 0; n < (i < 6 ? 2 : 1); n++) send("s", { actions: ACTION_FIRE, aim: 0 });
        room.runTick();
        if (hp("t") < before) hits++;
      }
    });
    expect(hits).toBe(3);
    expect(counts.cooldown).toBe(ticks + 6 - 3);
  });

  it("a refused action leaves the input's movement alone (R85-09)", () => {
    const { room, send, place, pos } = setup(["p"]);
    place({ p: [600, 450] });
    send("p", { actions: ACTION_FIRE });
    room.runTick();
    const { x } = pos("p");
    send("p", { actions: ACTION_FIRE, move: { x: 1, y: 0 } });
    room.runTick();
    expect(pos("p").x).toBe(x + PLAYER_SPEED);
  });

  it("a dead player's actions do nothing and are counted under dead, not cooldown (S3 AC5)", () => {
    const { room, send, place, kill, hp, get } = setup(["s", "t"]);
    place({ s: [600, 450], t: [700, 450] });
    kill("s", "t");
    const before = { ...(get("t").state.toJSON() as object) };
    const counts = countsDuring(() => {
      send("t", { actions: ACTION_FIRE | ACTION_DASH | ACTION_SHIELD, aim: Math.PI, move: { x: 1, y: 0 } });
      room.runTick();
    });
    expect(counts).toMatchObject({ cooldown: 0, dead: 3 });
    expect(hp("s")).toBe(MAX_HP);
    expect(get("t").state.toJSON()).toEqual({ ...before, lastProcessedSeq: get("t").seq });
  });
});

describe("what a client can say (S3 AC6)", () => {
  it("has no field for HP, damage, a position, a cooldown or the rewind", () => {
    expect(Object.keys(inputMsgSchema.shape).sort()).toEqual(["actions", "aim", "move", "seq", "viewTick"]);
  });

  it("uses the same action bits in the protocol and in game-core", () => {
    expect(Action).toEqual({ FIRE: ACTION_FIRE, DASH: ACTION_DASH, SHIELD: ACTION_SHIELD, RELOAD: ACTION_RELOAD });
  });
});
