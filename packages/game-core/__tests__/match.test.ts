/** Sprint 4 rules: safe zone, pickups, elimination credit, scores, placements and the end of a match. */
import { describe, expect, it } from "vitest";
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_SHIELD,
  ARENA_HEIGHT,
  ARENA_MAP,
  ARENA_WIDTH,
  ELIMINATION_SCORE,
  HEALTH_PICKUP_HP,
  LAST_STANDING_SCORE,
  MATCH_PICKUPS,
  MATCH_TICKS,
  MAX_HP,
  PICKUP_RADIUS,
  PICKUP_RESPAWN_TICKS,
  PLAYER_RADIUS,
  SURVIVAL_SCORE_PER_SECOND,
  TICK_RATE,
  ZONE_DAMAGE_PER_TICK,
  ZONE_RADII,
  ZONE_SHRINK_INTERVAL_TICKS,
  abandonMatch,
  checkMatchEnd,
  createPlayer,
  createState,
  damagePlayer,
  hashState,
  idleTick,
  isOutsideZone,
  nextZoneShrink,
  removePlayer,
  standings,
  startMatch,
  step,
  stepWithActions,
  updateMatch,
  zoneAt,
  type GameState,
  type MatchState,
  type Pickup,
  type PlayerState,
} from "../src/index.js";
import { randomPickupPlace } from "../src/pickups.js";

const CENTRE = { x: ARENA_WIDTH / 2, y: ARENA_HEIGHT / 2 };
const CORNER = { x: PLAYER_RADIUS, y: PLAYER_RADIUS };
const SECOND = TICK_RATE;

/** A match that has just started, with players at given places and no pickups in the way. */
function matchOf(places: Record<string, { x: number; y: number }>, pickups: Pickup[] = []): GameState {
  const players = Object.entries(places).map(([id, { x, y }]) => createPlayer(id, x, y));
  const state = startMatch({ ...createState(1), players });
  return { ...state, match: { ...state.match!, pickups } };
}
/** Players spread around the centre, safe in every zone. */
const safeMatch = (...ids: string[]) => matchOf(Object.fromEntries(ids.map((id, i) => [id, { x: CENTRE.x - 60 + 45 * i, y: CENTRE.y }])));
/** One server tick without inputs. */
const tick = (state: GameState) => checkMatchEnd(updateMatch(step(state)));
const ticks = (state: GameState, count: number) => {
  for (let i = 0; i < count; i++) state = tick(state);
  return state;
};
/** Jumps to `elapsed` ticks into the match without playing them. */
const at = (state: GameState, elapsed: number): GameState => ({ ...state, tick: state.match!.startTick + elapsed });
const player = (state: GameState, id: string) => state.players.find((p) => p.id === id)!;
const participant = (state: GameState, id: string) => state.match!.participants.find((p) => p.id === id)!;
const change = (state: GameState, id: string, fields: Partial<PlayerState>): GameState => ({
  ...state,
  players: state.players.map((p) => (p.id === id ? { ...p, ...fields } : p)),
});
const kill = (state: GameState, id: string, by?: string) => damagePlayer(state, id, MAX_HP, by);
const result = (state: GameState) =>
  Object.fromEntries(standings(state).map(({ id, eliminations, score, placement }) => [id, { eliminations, score, placement }]));
const survival = (elapsed: number) => Math.floor(elapsed / SECOND) * SURVIVAL_SCORE_PER_SECOND;

describe("the safe zone (R80-01-00)", () => {
  it("shrinks at each 30 s boundary and at no other tick of a match", () => {
    expect(ZONE_SHRINK_INTERVAL_TICKS).toBe(30 * SECOND);
    const changes: number[] = [];
    for (let t = 1; t <= MATCH_TICKS; t++) if (zoneAt(t).radius !== zoneAt(t - 1).radius) changes.push(t);
    expect(changes).toEqual([30, 60, 90, 120, 150].map((s) => s * SECOND));
    for (let i = 1; i < ZONE_RADII.length; i++) expect(ZONE_RADII[i]).toBeLessThan(ZONE_RADII[i - 1]!);
  });

  it("announces the next shrink, until there is none left", () => {
    for (let t = 0; t < 5 * ZONE_SHRINK_INTERVAL_TICKS; t++) {
      const next = nextZoneShrink(t)!;
      expect(next.elapsed).toBeGreaterThan(t);
      expect(zoneAt(next.elapsed).radius).toBe(next.radius);
      expect(zoneAt(next.elapsed - 1).radius).toBe(zoneAt(t).radius);
    }
    expect(nextZoneShrink(5 * ZONE_SHRINK_INTERVAL_TICKS)).toBeNull();
    expect(nextZoneShrink(MATCH_TICKS)).toBeNull();
  });

  it("covers the whole arena at first", () => {
    for (const x of [0, ARENA_WIDTH]) for (const y of [0, ARENA_HEIGHT]) expect(isOutsideZone(zoneAt(0), { x, y })).toBe(false);
  });

  it("counts the edge as inside", () => {
    const zone = { x: 0, y: 0, radius: 5 };
    expect(isOutsideZone(zone, { x: 3, y: 4 })).toBe(false);
    expect(isOutsideZone(zone, { x: 3, y: 4.001 })).toBe(true);
  });

  it("takes HP on every tick from a player outside, from the shrink on, and none from a player inside", () => {
    let state = matchOf({ in: CENTRE, in2: { x: CENTRE.x + 50, y: CENTRE.y }, out: CORNER });
    state = ticks(state, ZONE_SHRINK_INTERVAL_TICKS - 1);
    expect(player(state, "out").hp).toBe(MAX_HP);
    for (let i = 1; i <= 20; i++) {
      state = tick(state);
      expect(state.match!.zone.radius).toBe(ZONE_RADII[1]);
      expect(player(state, "out").hp).toBe(MAX_HP - i * ZONE_DAMAGE_PER_TICK);
      expect(player(state, "in").hp).toBe(MAX_HP);
    }
  });

  it("goes through a shield, eliminates at 0 HP and credits nobody", () => {
    let state = change(at(matchOf({ a: CENTRE, b: { x: CENTRE.x + 50, y: CENTRE.y }, out: CORNER }), 900), "out", { hp: 2, shieldUntil: 1e6 });
    state = tick(state);
    expect(player(state, "out")).toMatchObject({ hp: 1, alive: true });
    state = tick(state);
    expect(player(state, "out")).toMatchObject({ hp: 0, alive: false });
    expect(participant(state, "out").eliminatedAt).toBe(state.tick);
    expect(state.match!.participants.map((p) => p.eliminations)).toEqual([0, 0, 0]);
    expect(player(tick(state), "out").hp).toBe(0);
  });

  it("does nothing without a match, or after its end", () => {
    const empty = createState(1);
    expect(updateMatch(empty)).toBe(empty);
    expect(checkMatchEnd(empty)).toBe(empty);
    expect(standings(empty)).toEqual([]);
    const over = checkMatchEnd(at(matchOf({ a: CENTRE, out: CORNER }), MATCH_TICKS));
    expect(updateMatch(over)).toBe(over);
  });
});

describe("pickups (R80-02-00)", () => {
  const health: Pickup = { id: 1, kind: "health", ...CENTRE };
  const reset: Pickup = { id: 1, kind: "cooldown_reset", ...CENTRE };
  const FAR = { x: 300, y: 300 };

  it.each([
    [MAX_HP - HEALTH_PICKUP_HP - 10, MAX_HP - 10],
    [MAX_HP - HEALTH_PICKUP_HP + 10, MAX_HP],
    [MAX_HP, MAX_HP], // used up all the same (R85-11)
  ])("health takes %i HP to %i and is gone", (hp, expected) => {
    const state = tick(change(matchOf({ a: CENTRE, b: FAR }, [health]), "a", { hp }));
    expect(player(state, "a").hp).toBe(expected);
    expect(state.match!.pickups).toEqual([]);
  });

  it("a cooldown reset makes every ability available in the very next input", () => {
    const all = { move: { x: 0, y: 0 }, aim: 0, actions: ACTION_FIRE | ACTION_DASH | ACTION_SHIELD };
    const used = step(matchOf({ a: CENTRE, b: FAR }, [reset]), new Map([["a", all]]));
    const refused = stepWithActions(used, new Map([["a", all]]));
    expect(refused.actions.get("a")!.accepted).toBe(0);
    // The dash's first step stays within reach of the pickup.
    const collected = updateMatch(used);
    expect(collected.match!.pickups).toEqual([]);
    expect(player(collected, "a").shieldUntil).toBe(player(used, "a").shieldUntil);
    expect(stepWithActions(collected, new Map([["a", all]])).actions.get("a")!.accepted).toBe(all.actions);
  });

  it("a reset never makes an ability ready later than it was (R85-11)", () => {
    const state = tick(matchOf({ a: CENTRE, b: FAR }, [reset]));
    expect(player(state, "a")).toMatchObject({ fireReadyAt: 0, dashReadyAt: 0, shieldReadyAt: 0 });
    expect(state.match!.pickups).toEqual([]);
  });

  it("is collected by touching it, and not from further away", () => {
    const reach = PLAYER_RADIUS + PICKUP_RADIUS;
    const near = (distance: number) => tick(matchOf({ a: { x: CENTRE.x + distance, y: CENTRE.y }, b: FAR }, [health])).match!.pickups.length;
    expect(near(reach)).toBe(0);
    expect(near(reach + 0.01)).toBe(1);
  });

  it("goes to one player only: the nearest, or the lower id at the same distance (R85-10)", () => {
    const collect = (a: number, b: number) => {
      let state = matchOf({ a: { x: CENTRE.x - a, y: CENTRE.y }, b: { x: CENTRE.x + b, y: CENTRE.y } }, [health]);
      state = change(change(state, "a", { hp: 10 }), "b", { hp: 10 });
      state = updateMatch({ ...state, tick: state.tick + 1 });
      return [player(state, "a").hp, player(state, "b").hp];
    };
    expect(collect(30, 25)).toEqual([10, 10 + HEALTH_PICKUP_HP]);
    expect(collect(25, 30)).toEqual([10 + HEALTH_PICKUP_HP, 10]);
    expect(collect(25, 25)).toEqual([10 + HEALTH_PICKUP_HP, 10]);
  });

  it("can't be collected by a dead player, nor save one the zone finishes in the same tick", () => {
    const dead = kill(matchOf({ a: CENTRE, b: FAR, c: { x: 1200, y: 450 } }, [health]), "a", "b");
    expect(tick(dead).match!.pickups).toEqual([health]);
    const corner = { ...health, ...CORNER };
    const dying = change(at(matchOf({ a: CORNER, b: CENTRE }, [corner]), 900), "a", { hp: ZONE_DAMAGE_PER_TICK });
    const after = tick(dying);
    expect(player(after, "a").alive).toBe(false);
    expect(after.match!.pickups).toEqual([corner]); // still there, though outside the zone (R85-12)
  });

  it("starts with the full set, and replaces a collected one 10 s later with a new id", () => {
    let state = startMatch({ ...createState(5), players: [createPlayer("a", -500, -500), createPlayer("b", -900, -900)] });
    expect(state.match!.pickups.map((p) => p.kind)).toEqual(MATCH_PICKUPS);
    expect(state.match!.pickups.map((p) => p.id)).toEqual([1, 2, 3, 4, 5]);
    const [, , , taken] = state.match!.pickups;
    // Players outside the arena can't touch anything, so only this visit collects.
    state = updateMatch({ ...change(state, "a", { x: taken!.x, y: taken!.y }), tick: 1 });
    state = change(state, "a", { x: -500, y: -500 });
    expect(state.match!.pickups.map((p) => p.id)).toEqual([1, 2, 3, 5]);
    state = updateMatch({ ...state, tick: PICKUP_RESPAWN_TICKS });
    expect(state.match!.pickups).toHaveLength(4);
    state = updateMatch({ ...state, tick: PICKUP_RESPAWN_TICKS + 1 });
    expect(state.match!.pickups.map((p) => p.id)).toEqual([1, 2, 3, 5, 6]);
    expect(state.match!.pickups[4]!.kind).toBe("cooldown_reset");
    expect(state.match!.respawns).toEqual([]);
  });

  it("appears only where all of it is inside the arena and the current zone (R85-12)", () => {
    for (const radius of ZONE_RADII) {
      let rng = { seed: 99 };
      for (let i = 0; i < 500; i++) {
        const [{ x, y }, next] = randomPickupPlace(rng, { ...zoneAt(0), radius });
        rng = next;
        expect(Math.hypot(x - CENTRE.x, y - CENTRE.y)).toBeLessThanOrEqual(radius - PICKUP_RADIUS + 1e-9);
        expect(x).toBeGreaterThanOrEqual(PICKUP_RADIUS);
        expect(x).toBeLessThanOrEqual(ARENA_MAP.width - PICKUP_RADIUS);
        expect(y).toBeGreaterThanOrEqual(PICKUP_RADIUS);
        expect(y).toBeLessThanOrEqual(ARENA_MAP.height - PICKUP_RADIUS);
      }
    }
  });
});

describe("who is credited with an elimination (R30-15-00)", () => {
  const credits = (state: GameState) => Object.fromEntries(state.match!.participants.map((p) => [p.id, p.eliminations]));

  it("the attacker whose damage kills, and nobody who hurt the target before", () => {
    let state = safeMatch("a", "b", "c");
    state = damagePlayer(state, "c", MAX_HP - 1, "a");
    expect(credits(state)).toEqual({ a: 0, b: 0, c: 0 });
    state = damagePlayer(state, "c", 25, "b");
    expect(credits(state)).toEqual({ a: 0, b: 1, c: 0 });
    // The dead can't be killed again.
    expect(damagePlayer(state, "c", 25, "a")).toBe(state);
  });

  it("nobody for damage without an attacker", () => {
    expect(credits(kill(safeMatch("a", "b"), "b"))).toEqual({ a: 0, b: 0 });
  });

  it("an attacker who has died or left since (R85-09)", () => {
    const start = safeMatch("a", "b", "c", "d");
    expect(credits(kill(kill(start, "a", "d"), "b", "a"))).toMatchObject({ a: 1, d: 1 });
    expect(credits(kill(removePlayer(start, "a"), "b", "a"))).toMatchObject({ a: 1 });
  });

  it("the shooter, when the zone finishes a player they hit in the same tick (R85-08)", () => {
    const start = change(at(matchOf({ a: CENTRE, b: { x: CENTRE.x + 50, y: CENTRE.y }, out: CORNER }), 1000), "out", { hp: 26 });
    const shot = damagePlayer(step(start), "out", 25, "a");
    expect(player(shot, "out").hp).toBe(1);
    const state = updateMatch(shot);
    expect(player(state, "out").alive).toBe(false);
    expect(credits(state)).toEqual({ a: 1, b: 0, out: 0 });
    // A tick later it is the zone alone.
    const later = change(shot, "out", { hp: 2 });
    expect(credits(updateMatch(step(updateMatch(later))))).toEqual({ a: 0, b: 0, out: 0 });
  });

  it("once, when combat alone already killed the player the zone would have hurt (R85-08)", () => {
    const start = at(matchOf({ a: CENTRE, b: { x: CENTRE.x + 50, y: CENTRE.y }, out: CORNER }), 1000);
    expect(credits(updateMatch(kill(step(start), "out", "a")))).toEqual({ a: 1, b: 0, out: 0 });
  });
});

describe("deaths and damage dealt (S5, GAME-10)", () => {
  const stats = (state: GameState) => Object.fromEntries(standings(state).map(({ id, deaths, damageDealt }) => [id, [deaths, damageDealt]]));

  it("count the HP a hit really took: not what was left over, and nothing through a shield", () => {
    let state = change(safeMatch("a", "b", "c"), "c", { hp: 30 });
    state = damagePlayer(state, "c", 25, "a");
    expect(stats(state)).toEqual({ a: [0, 25], b: [0, 0], c: [0, 0] });
    state = damagePlayer(state, "c", 25, "a"); // only 5 HP were left
    expect(stats(state)).toEqual({ a: [0, 30], b: [0, 0], c: [1, 0] });
    expect(damagePlayer(state, "c", 25, "b")).toBe(state);
    const shielded = change(state, "b", { shieldUntil: state.tick + 10 });
    expect(stats(damagePlayer(shielded, "b", 25, "a"))).toEqual(stats(state));
  });

  it("credit an attacker who has left, and nobody for damage without one", () => {
    const start = removePlayer(safeMatch("a", "b", "c"), "a");
    expect(stats(damagePlayer(damagePlayer(start, "b", 25, "a"), "b", 25))).toEqual({ a: [1, 25], b: [0, 0], c: [0, 0] });
  });

  it("count the zone's victims as dead, with no damage dealt, and leaving as one death however it happens (R85-12-00)", () => {
    const start = change(at(matchOf({ a: CENTRE, b: { x: CENTRE.x + 50, y: CENTRE.y }, out: CORNER }), 1000), "out", { hp: 1 });
    const state = updateMatch(step(start));
    expect(stats(state)).toEqual({ a: [0, 0], b: [0, 0], out: [1, 0] });
    expect(stats(removePlayer(removePlayer(state, "out"), "b"))).toEqual({ a: [0, 0], b: [1, 0], out: [1, 0] });
  });
});

describe("the end of a match (R30-17-00)", () => {
  it("comes after exactly 180 s with two players alive, once", () => {
    expect(MATCH_TICKS).toBe(180 * SECOND);
    let state = ticks(safeMatch("a", "b"), MATCH_TICKS - 1);
    expect(state.match!.end).toBeNull();
    state = tick(state);
    expect(state.match!.end).toEqual({ tick: MATCH_TICKS, reason: "time" });
    expect(tick(state).match).toBe(state.match);
  });

  it("comes as soon as one player is left", () => {
    let state = ticks(safeMatch("a", "b", "c"), 10);
    state = tick(kill(state, "a", "b"));
    expect(state.match!.end).toBeNull();
    state = tick(kill(state, "c", "b"));
    expect(state.match!.end).toEqual({ tick: 12, reason: "elimination" });
  });

  it("counts everything in a tick that has both the time limit and the last elimination (R85-13)", () => {
    const last = step(at(safeMatch("a", "b", "c"), MATCH_TICKS - 1));
    const state = checkMatchEnd(updateMatch(kill(kill(last, "b", "a"), "c", "a")));
    expect(state.match!.end).toEqual({ tick: MATCH_TICKS, reason: "elimination" });
    expect(result(state)["a"]).toEqual({ eliminations: 2, score: 2 * ELIMINATION_SCORE + survival(MATCH_TICKS) + LAST_STANDING_SCORE, placement: 1 });
  });

  it("freezes players, scores and the RNG in idle ticks", () => {
    const over = checkMatchEnd(at(change(safeMatch("a", "b"), "a", { vx: 10, x: CENTRE.x + 1, y: CENTRE.y }), MATCH_TICKS));
    const later = idleTick(idleTick(over));
    expect(later.tick).toBe(over.tick + 2);
    expect(later.rng).toEqual(over.rng);
    expect(player(later, "a")).toEqual({ ...player(over, "a"), vx: 0, vy: 0 });
    expect(standings(later)).toEqual(standings(over));
    expect(standings(removePlayer(later, "a"))).toEqual(standings(over)); // leaving the results screen changes nothing
  });
});

describe("scores and placements (R80-03-00)", () => {
  it("score = eliminations × 100 + survival + last standing, and everyone gets a placement", () => {
    let state = ticks(safeMatch("a", "b", "c", "d"), 40 * SECOND);
    state = kill(step(state), "d", "a"); // tick 1201
    state = ticks(state, 60 * SECOND);
    state = kill(step(state), "a", "b"); // tick 3002
    state = kill(ticks(state, SECOND), "c", "b"); // tick 3032
    state = checkMatchEnd(state);
    expect(ELIMINATION_SCORE).toBe(100);
    expect(result(state)).toEqual({
      a: { eliminations: 1, score: 100 + 100, placement: 3 },
      b: { eliminations: 2, score: 200 + 101 + LAST_STANDING_SCORE, placement: 1 },
      c: { eliminations: 0, score: 101, placement: 2 },
      d: { eliminations: 0, score: 40, placement: 4 },
    });
  });

  it("has a running score but no placement or bonus before the end", () => {
    const state = kill(ticks(safeMatch("a", "b"), 5 * SECOND), "b", "a");
    expect(result(state)).toEqual({ a: { eliminations: 1, score: 105, placement: 0 }, b: { eliminations: 0, score: 5, placement: 0 } });
  });

  it("orders survivors by score, above everyone eliminated, and gives several survivors no bonus", () => {
    let state = at(safeMatch("a", "b", "c", "d"), 100 * SECOND);
    state = kill(kill(state, "d", "c"), "c", "b");
    state = checkMatchEnd(at(state, MATCH_TICKS));
    expect(result(state)).toEqual({
      a: { eliminations: 0, score: 180, placement: 2 },
      b: { eliminations: 1, score: 280, placement: 1 },
      // c and d went in the same tick, so they share a placement whatever their scores.
      c: { eliminations: 1, score: 200, placement: 3 },
      d: { eliminations: 0, score: 100, placement: 3 },
    });
  });

  it("lets equal survivors share a placement and skips the next", () => {
    const state = checkMatchEnd(at(kill(at(safeMatch("a", "b", "c"), 50), "c"), MATCH_TICKS));
    expect(standings(state).map((s) => s.placement)).toEqual([1, 1, 3]);
  });

  it("shares first place without a bonus if the last players go in the same tick (R85-07)", () => {
    let state = at(matchOf({ a: CORNER, b: { x: ARENA_WIDTH - 20, y: 20 } }), 1000);
    state = tick(change(change(state, "a", { hp: 1 }), "b", { hp: 1 }));
    expect(state.match!.end?.reason).toBe("elimination");
    expect(result(state)).toEqual({ a: { eliminations: 0, score: 33, placement: 1 }, b: { eliminations: 0, score: 33, placement: 1 } });
  });

  it("keeps a placement for a player who leaves, from the next tick on (R85-05)", () => {
    let state = ticks(safeMatch("a", "b", "c"), 59);
    state = kill(state, "a", "b");
    state = removePlayer(state, "c");
    expect(player(state, "c")).toBeUndefined();
    expect(participant(state, "c").eliminatedAt).toBe(60);
    state = tick(state);
    expect(result(state)).toEqual({
      a: { eliminations: 0, score: 1, placement: 3 },
      b: { eliminations: 1, score: 100 + 2 + LAST_STANDING_SCORE, placement: 1 },
      c: { eliminations: 0, score: 2, placement: 2 },
    });
    // A dead player who leaves stays where they were.
    expect(participant(removePlayer(state, "a"), "a").eliminatedAt).toBe(59);
  });
});

describe("hashState covers the match (R50-07-00)", () => {
  const base = tick(matchOf({ a: CENTRE, b: CORNER }, [{ id: 3, kind: "health", x: 100, y: 700 }]));
  const withMatch = (fields: Partial<MatchState>): GameState => ({ ...base, match: { ...base.match!, ...fields } });
  const [a, b] = base.match!.participants;

  it.each<[string, GameState]>([
    ["no match", { ...base, match: null }],
    ["another start", withMatch({ startTick: 5 })],
    ["another zone", withMatch({ zone: { ...base.match!.zone, radius: 1 } })],
    ["a pickup elsewhere", withMatch({ pickups: [{ id: 3, kind: "health", x: 101, y: 700 }] })],
    ["another kind of pickup", withMatch({ pickups: [{ id: 3, kind: "cooldown_reset", x: 100, y: 700 }] })],
    ["a pending respawn", withMatch({ respawns: [{ kind: "health", at: 9 }] })],
    ["another next id", withMatch({ nextPickupId: 40 })],
    ["an elimination", withMatch({ participants: [{ ...a!, eliminations: 1 }, b!] })],
    ["a death", withMatch({ participants: [{ ...a!, deaths: 1 }, b!] })],
    ["damage dealt", withMatch({ participants: [{ ...a!, damageDealt: 1 }, b!] })],
    ["an eliminated player", withMatch({ participants: [{ ...a!, eliminatedAt: 1 }, b!] })],
    ["a last hit", withMatch({ participants: [{ ...a!, lastHitBy: "b" }, b!] })],
    ["an end", withMatch({ end: { tick: 1, reason: "time" } })],
    ["another reason", withMatch({ end: { tick: 1, reason: "elimination" } })],
  ])("%s changes the hash", (_case, other) => {
    expect(hashState(other)).not.toBe(hashState(base));
  });

  it("all of them differently", () => {
    expect(hashState(withMatch({ end: { tick: 1, reason: "time" } }))).not.toBe(hashState(withMatch({ end: { tick: 1, reason: "elimination" } })));
    expect(hashState({ ...base })).toBe(hashState(base));
  });
});

describe("a match that every human has left (R30-03-00)", () => {
  it("ends there, with the others ahead of those who left", () => {
    let state = ticks(safeMatch("bot-1", "bot-2", "human"), 5 * SECOND);
    state = abandonMatch(removePlayer(state, "human"));
    expect(state.match!.end).toEqual({ tick: 5 * SECOND + 1, reason: "abandoned" });
    expect(standings(state).map(({ id, placement, deaths }) => [id, placement, deaths])).toEqual([
      ["bot-1", 1, 0],
      ["bot-2", 1, 0],
      ["human", 3, 1],
    ]);
  });

  it("ends by the rules if they apply: with one player left, or none", () => {
    const one = abandonMatch(removePlayer(safeMatch("bot-1", "human"), "human"));
    expect(one.match!.end!.reason).toBe("elimination");
    const none = abandonMatch(removePlayer(removePlayer(safeMatch("a", "b"), "a"), "b"));
    expect(none.match!.end!.reason).toBe("elimination");
    expect(standings(none).map((s) => s.placement)).toEqual([1, 1]);
  });

  it("changes nothing about a match that is over, or that never started", () => {
    const over = ticks(safeMatch("a"), 1);
    expect(abandonMatch(over).match).toEqual(over.match);
    expect(abandonMatch(createState(1)).match).toBeNull();
  });
});
