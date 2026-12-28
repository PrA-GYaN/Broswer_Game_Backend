/**
 * Determinism test (S1-T07, SRS §12): the same seed and the same inputs must
 * give the same state hash, in this run and in every later run.
 *
 * CI runs it on the server's Node version (.nvmrc, the same version the
 * Dockerfile uses). Floating-point results are only guaranteed identical on
 * that engine and version.
 *
 * GOLDEN_HASH pins the result across runs. It changes only when the
 * simulation rules change. If you changed the rules on purpose, update it in
 * the same commit and say so in the PR; if you didn't, you broke determinism.
 */
import { describe, expect, it } from "vitest";
import {
  LASER_DAMAGE,
  MATCH_TICKS,
  addPlayer,
  checkMatchEnd,
  createState,
  damagePlayer,
  hashState,
  nextRandom,
  removePlayer,
  standings,
  startMatch,
  step,
  updateMatch,
  type GameState,
  type PlayerInput,
  type RngState,
} from "../src/index.js";

const SEED = 42;
const TICKS = 3_000; // 100 s of play at 30 Hz
const GOLDEN_HASH = "3000:1306385064:e8146fef";

const PLAYERS = ["p1", "p2", "p3", "p4", "p5", "p6"];

/**
 * A scripted match: players join over the first second, one leaves at tick
 * 1500 and rejoins at 2000, and each player changes direction and aim every
 * 15 ticks. Inputs come from their own seeded generator, so the script is
 * identical on every run.
 */
function play(seed: number, ticks: number, onTick?: (state: GameState) => void): GameState {
  let state = createState(seed);
  let script: RngState = { seed: 1234 };
  const draw = () => {
    const [value, next] = nextRandom(script);
    script = next;
    return value;
  };
  const held = new Map<string, PlayerInput>();

  for (let t = 0; t < ticks; t++) {
    const joining = PLAYERS[t / 5];
    if (joining) state = addPlayer(state, joining);
    if (t === 1_500) state = removePlayer(state, "p3");
    if (t === 2_000) state = addPlayer(state, "p3");

    if (t % 15 === 0) {
      for (const p of state.players) {
        // Directions in {-1, 0, 1} like WASD, aim in [-π, π].
        const axis = () => Math.floor(draw() * 3) - 1;
        held.set(p.id, { move: { x: axis(), y: axis() }, aim: (draw() * 2 - 1) * Math.PI, actions: Math.floor(draw() * 8) });
      }
    }
    state = step(state, held);
    onTick?.(state);
  }
  return state;
}

describe(`determinism on Node ${process.version} (S1-T07)`, () => {
  it("gives identical hashes, tick by tick, for the same seed and inputs", () => {
    const first: string[] = [];
    const second: string[] = [];
    play(SEED, TICKS, (s) => first.push(hashState(s)));
    play(SEED, TICKS, (s) => second.push(hashState(s)));
    expect(second).toEqual(first);
  });

  it("matches the hash recorded from earlier runs (across runs)", () => {
    const final = play(SEED, TICKS);
    expect(final.players).toHaveLength(PLAYERS.length);
    expect(hashState(final)).toBe(GOLDEN_HASH);
  });

  it("diverges for a different seed", () => {
    expect(hashState(play(SEED + 1, TICKS))).not.toBe(hashState(play(SEED, TICKS)));
  });

  it("wraps a seed beyond the 32-bit range the way the RNG does (R85-03)", () => {
    expect(hashState(play(2 ** 32 + SEED, 300))).toBe(hashState(play(SEED, 300)));
    expect(hashState(play(-(2 ** 32) + SEED, 300))).toBe(hashState(play(SEED, 300)));
    // 2^53 wraps to 0. Without the wrap, adding to it would lose bits before the RNG's own wrap.
    expect(hashState(play(2 ** 53, 300))).toBe(hashState(play(0, 300)));
    expect(hashState(play(2 ** 53, 300))).toBe(hashState(play(2 ** 53, 300)));
  });

  it("stays deterministic through RNG state wrap-around over a long match", () => {
    // 1 million ticks (over 9 hours at 30 Hz) of an empty arena: the seed wraps many times.
    let a = createState(SEED);
    let b = createState(SEED);
    for (let i = 0; i < 1_000_000; i++) {
      a = step(a);
      b = step(b);
    }
    expect(hashState(a)).toBe(hashState(b));
  });
});

/**
 * A whole match with the rules of Sprint 4. GOLDEN_HASH above has none, so it did
 * not change with them; this hash pins zone, pickups, credit and the end.
 */
describe("determinism of a match (R40-01-00)", () => {
  const GOLDEN_MATCH_HASH = "4562:1636083440:a9b8339b:c5a4fed5";

  function playMatch(seed: number, onTick?: (state: GameState) => void): GameState {
    let state = createState(seed);
    let script: RngState = { seed: 99 };
    const draw = () => {
      const [value, next] = nextRandom(script);
      script = next;
      return value;
    };
    for (const id of PLAYERS) state = addPlayer(state, id);
    state = startMatch(state);
    const held = new Map<string, PlayerInput>();
    for (let t = 1; t <= MATCH_TICKS && !state.match!.end; t++) {
      if (t % 15 === 1) {
        for (const { id, x, y } of state.players) {
          // Mostly towards the centre, so that some players outlive the shrinking zone.
          const axis = (offset: number) => (draw() < 0.3 ? Math.floor(draw() * 3) - 1 : Math.sign(offset));
          held.set(id, { move: { x: axis(800 - x), y: axis(450 - y) }, aim: 0, actions: Math.floor(draw() * 8) });
        }
      }
      state = step(state, held);
      if (t % 200 === 0) {
        const pick = () => PLAYERS[Math.floor(draw() * PLAYERS.length)]!;
        state = damagePlayer(state, pick(), LASER_DAMAGE, pick());
      }
      if (t === 2_500) state = removePlayer(state, "p4");
      state = checkMatchEnd(updateMatch(state));
      onTick?.(state);
    }
    return state;
  }

  it("gives identical states, scores and placements for the same seed and inputs", () => {
    const first: string[] = [];
    const second: string[] = [];
    const a = playMatch(SEED, (s) => first.push(hashState(s)));
    const b = playMatch(SEED, (s) => second.push(hashState(s)));
    expect(second).toEqual(first);
    expect(standings(b)).toEqual(standings(a));
    expect(a.match!.end).not.toBeNull();
    expect(a.match!.nextPickupId).toBeGreaterThan(6); // pickups were collected and replaced
  });

  it("matches the hash recorded from earlier runs", () => {
    expect(hashState(playMatch(SEED))).toBe(GOLDEN_MATCH_HASH);
  });

  it("diverges for a different seed", () => {
    expect(hashState(playMatch(SEED + 1))).not.toBe(hashState(playMatch(SEED)));
  });
});
