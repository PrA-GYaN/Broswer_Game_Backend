import { describe, expect, it } from "vitest";
import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  TICK_MS,
  TICK_RATE,
  addPlayer,
  advancePlayer,
  createState,
  hashState,
  nextRandom,
  removePlayer,
  step,
  type GameState,
  type PlayerInput,
} from "../src/index.js";

/** Recursively freezes a state, so any write inside game-core throws (ES modules are strict). */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const right: PlayerInput = { move: { x: 1, y: 0 }, aim: 0.25, actions: 0 };

describe("fixed timestep (S1-T02)", () => {
  it("advances exactly one tick per step at 30 Hz", () => {
    expect(TICK_RATE).toBe(30);
    expect(TICK_MS).toBe(1000 / 30);
    expect(step(createState(7)).tick).toBe(1);
  });

  it("takes no dt: step's only arguments are the state and this tick's inputs", () => {
    expect(step.length).toBe(2);
  });
});

describe("seeded RNG in the game state (S1-T03)", () => {
  it("advances the RNG stored in the state once per tick", () => {
    const state = createState(99);
    expect(step(state).rng).toEqual(nextRandom(state.rng)[1]);
  });

  it("keeps the Sprint 0 behaviour of step and hashState for an empty arena", () => {
    const after = step(createState(7));
    expect(after).toEqual({ tick: 1, rng: nextRandom({ seed: 7 })[1], guns: createState(7).guns, players: [], match: null });
    expect(hashState(after)).toBe(`1:${after.rng.seed >>> 0}`);
  });
});

describe("players", () => {
  it("spawns a player inside the arena at an RNG-drawn point, at rest", () => {
    const state = addPlayer(createState(1), "a");
    const [p] = state.players;
    expect(p).toMatchObject({ id: "a", vx: 0, vy: 0, aim: 0 });
    expect(p!.x).toBeGreaterThanOrEqual(PLAYER_RADIUS);
    expect(p!.x).toBeLessThanOrEqual(ARENA_WIDTH - PLAYER_RADIUS);
    expect(p!.y).toBeGreaterThanOrEqual(PLAYER_RADIUS);
    expect(p!.y).toBeLessThanOrEqual(ARENA_HEIGHT - PLAYER_RADIUS);
    // Two draws were taken from the seeded RNG.
    expect(state.rng).toEqual(nextRandom(nextRandom({ seed: 1 })[1])[1]);
  });

  it("keeps players sorted by id whatever the join order", () => {
    let state = createState(3);
    for (const id of ["m", "b", "z", "a"]) state = addPlayer(state, id);
    expect(state.players.map((p) => p.id)).toEqual(["a", "b", "m", "z"]);
  });

  it("ignores a second join with the same id and a leave with an unknown id", () => {
    const state = addPlayer(createState(3), "a");
    expect(addPlayer(state, "a")).toBe(state);
    expect(removePlayer(state, "nobody")).toBe(state);
  });

  it("removes a player who leaves", () => {
    const state = addPlayer(addPlayer(createState(3), "a"), "b");
    expect(removePlayer(state, "a").players.map((p) => p.id)).toEqual(["b"]);
  });
});

describe("step with players", () => {
  it("applies each player's input; a player without input stands still and keeps their aim", () => {
    let state = addPlayer(addPlayer(createState(5), "a"), "b");
    // Put them far apart so collisions don't interfere.
    state = { ...state, players: state.players.map((p, i) => ({ ...p, x: 200 + i * 600, y: 400, aim: 1 })) };
    const next = step(state, new Map([["a", right]]));
    expect(next.players[0]).toMatchObject({ id: "a", x: 200 + PLAYER_SPEED, y: 400, vx: PLAYER_SPEED, vy: 0, aim: 0.25 });
    expect(next.players[1]).toMatchObject({ id: "b", x: 800, y: 400, vx: 0, vy: 0, aim: 1 });
  });

  it("ignores input for a player who is not in the arena", () => {
    const state = createState(5);
    expect(step(state, new Map([["ghost", right]]))).toEqual(step(state));
  });

  it("resolves collisions after movement", () => {
    let state = addPlayer(addPlayer(createState(5), "a"), "b");
    state = { ...state, players: [{ ...state.players[0]!, x: 300, y: 300 }, { ...state.players[1]!, x: 350, y: 300 }] };
    const next = step(state, new Map([["a", right]]));
    // a moved 10 to the right, into b: they end up exactly 2 radii apart.
    expect(next.players[1]!.x - next.players[0]!.x).toBeCloseTo(2 * PLAYER_RADIUS, 9);
  });

  it("walks a player into the wall and stops them there", () => {
    let state = addPlayer(createState(5), "a");
    state = { ...state, players: [{ ...state.players[0]!, x: ARENA_WIDTH - PLAYER_RADIUS - 5, y: 300 }] };
    const next = step(step(state, new Map([["a", right]])), new Map([["a", right]]));
    expect(next.players[0]!.x).toBe(ARENA_WIDTH - PLAYER_RADIUS);
  });

  it("is pure: a deeply frozen state steps without errors and is left unchanged (S1-T01)", () => {
    const state: GameState = deepFreeze(addPlayer(addPlayer(createState(11), "a"), "b"));
    const snapshot = structuredClone(state);
    const inputs = deepFreeze(new Map([["a", right]]));
    const next = step(state, inputs);
    expect(state).toEqual(snapshot);
    expect(next).not.toBe(state);
    expect(step(state, inputs)).toEqual(next);
  });
});

describe("advancePlayer (a second input in one tick, S2-T02)", () => {
  /** Two players far apart, so collisions don't interfere. */
  function pair(): GameState {
    const state = addPlayer(addPlayer(createState(5), "a"), "b");
    return { ...state, players: state.players.map((p, i) => ({ ...p, x: 200 + i * 600, y: 400, aim: 1 })) };
  }

  it("moves only that player by one tick, without advancing the tick or the RNG", () => {
    const state = pair();
    const next = advancePlayer(state, "a", right);
    expect(next.players[0]).toMatchObject({ x: 200 + PLAYER_SPEED, y: 400, vx: PLAYER_SPEED, aim: 0.25 });
    expect(next.players[1]).toBe(state.players[1]);
    expect(next.tick).toBe(state.tick);
    expect(next.rng).toBe(state.rng);
  });

  it("moves a player exactly as far as a step with the same input", () => {
    const state = pair();
    expect(advancePlayer(state, "a", right).players).toEqual(step(state, new Map([["a", right]])).players);
    const twice = advancePlayer(step(state, new Map([["a", right]])), "a", right);
    expect(twice.players[0]!.x).toBe(200 + 2 * PLAYER_SPEED);
  });

  it("applies the same collision and wall rules as step", () => {
    let state = pair();
    state = { ...state, players: [{ ...state.players[0]!, x: 300 }, { ...state.players[1]!, x: 350 }] };
    const inputs = new Map([["a", right]]);
    expect(advancePlayer(state, "a", right).players).toEqual(step(state, inputs).players);
    state = { ...state, players: [{ ...state.players[0]!, x: ARENA_WIDTH - PLAYER_RADIUS - 5 }, { ...state.players[1]!, x: 300 }] };
    expect(advancePlayer(state, "a", right).players[0]!.x).toBe(ARENA_WIDTH - PLAYER_RADIUS);
  });

  it("is pure, and ignores an unknown player", () => {
    const state = deepFreeze(pair());
    const snapshot = structuredClone(state);
    expect(advancePlayer(state, "a", deepFreeze({ ...right }))).toEqual(advancePlayer(state, "a", right));
    expect(state).toEqual(snapshot);
    expect(advancePlayer(state, "ghost", right)).toBe(state);
  });
});

describe("hashState", () => {
  it("changes when a position changes by a single bit", () => {
    const state = addPlayer(createState(1), "a");
    const p = state.players[0]!;
    const nudged = { ...state, players: [{ ...p, x: p.x + Number.EPSILON * p.x }] };
    expect(nudged.players[0]!.x).not.toBe(p.x);
    expect(hashState(nudged)).not.toBe(hashState(state));
  });

  it("changes with the player ids", () => {
    const a = addPlayer(createState(1), "a");
    const b = { ...a, players: [{ ...a.players[0]!, id: "b" }] };
    expect(hashState(a)).not.toBe(hashState(b));
  });
});
