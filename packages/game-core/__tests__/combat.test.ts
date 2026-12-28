/** Combat rules (Sprint 3): actions and cooldowns, dash, shield, the laser's hit test, HP and damage. */
import { describe, expect, it } from "vitest";
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_SHIELD,
  ARENA_WIDTH,
  DASH_COOLDOWN_TICKS,
  DASH_SPEED,
  DASH_TICKS,
  FIRE_INTERVAL_TICKS,
  LASER_DAMAGE,
  LASER_RANGE,
  MAX_HP,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  SHIELD_COOLDOWN_TICKS,
  SHIELD_TICKS,
  advancePlayer,
  advancePlayerWithActions,
  castLaser,
  createPlayer,
  createState,
  damagePlayer,
  hashState,
  hitboxOf,
  isShielded,
  step,
  stepWithActions,
  type GameState,
  type Hitbox,
  type PlayerInput,
  type PlayerState,
} from "../src/index.js";

const ALL = ACTION_FIRE | ACTION_DASH | ACTION_SHIELD;
const act = (actions: number, extra: Partial<PlayerInput> = {}): PlayerInput => ({ move: { x: 0, y: 0 }, aim: 0, actions, ...extra });
const right = { x: 1, y: 0 };
const left = { x: -1, y: 0 };

/** A state with these players, frozen so that any write throws. */
function arena(...players: PlayerState[]): GameState {
  return Object.freeze({ ...createState(1), players: Object.freeze(players.map((p) => Object.freeze(p))) });
}
const only = (state: GameState) => state.players[0]!;
const one = (input: PlayerInput) => new Map([["a", input]]);

/** Sends the same input every tick and returns the ticks at which `action` was accepted. */
function acceptedTicks(action: number, ticks: number): number[] {
  let state = arena(createPlayer("a", 800, 450));
  const accepted: number[] = [];
  for (let i = 0; i < ticks; i++) {
    const next = stepWithActions(state, one(act(action)));
    state = next.state;
    const result = next.actions.get("a")!;
    expect(result.accepted | result.onCooldown).toBe(action);
    if (result.accepted) accepted.push(state.tick);
  }
  return accepted;
}

describe("fire rate and cooldowns (S3-T03, S3-T04)", () => {
  it.each([
    ["FIRE", ACTION_FIRE, FIRE_INTERVAL_TICKS],
    ["DASH", ACTION_DASH, DASH_COOLDOWN_TICKS],
    ["SHIELD", ACTION_SHIELD, SHIELD_COOLDOWN_TICKS],
  ])("accepts %s on the first tick it is ready again and never sooner", (_name, action, interval) => {
    expect(acceptedTicks(action, 2 * interval + 1)).toEqual([1, 1 + interval, 1 + 2 * interval]);
  });

  it("sees the first input's cooldown in a second input of the same tick (R55-04-00)", () => {
    const first = stepWithActions(arena(createPlayer("a", 800, 450)), one(act(ALL)));
    expect(first.actions.get("a")).toEqual({ accepted: ALL, onCooldown: 0, whileDead: 0 });
    const second = advancePlayerWithActions(first.state, "a", act(ALL));
    expect(second.actions.get("a")).toEqual({ accepted: 0, onCooldown: ALL, whileDead: 0 });
    expect(only(second.state)).toMatchObject({ fireReadyAt: 1 + FIRE_INTERVAL_TICKS, dashReadyAt: 1 + DASH_COOLDOWN_TICKS });
  });

  it("judges a second input at the same tick as the first", () => {
    const first = step(arena(createPlayer("a", 800, 450)), one(act(0)));
    const second = advancePlayerWithActions(first, "a", act(ACTION_FIRE));
    expect(second.actions.get("a")!.accepted).toBe(ACTION_FIRE);
    expect(only(second.state).fireReadyAt).toBe(first.tick + FIRE_INTERVAL_TICKS);
  });

  it("judges each action on its own, and a refused one keeps the input's movement (R85-09)", () => {
    const player = { ...createPlayer("a", 800, 450), dashReadyAt: 50, fireReadyAt: 50 };
    const { state, actions } = stepWithActions(arena(player), one(act(ALL, { move: right, aim: 1 })));
    expect(actions.get("a")).toEqual({ accepted: ACTION_SHIELD, onCooldown: ACTION_FIRE | ACTION_DASH, whileDead: 0 });
    expect(only(state)).toMatchObject({ x: 800 + PLAYER_SPEED, aim: 1, dashTicksLeft: 0, dashReadyAt: 50, fireReadyAt: 50 });
  });

  it("ignores unknown action bits, and reports nothing for players without input", () => {
    const { state, actions } = stepWithActions(arena(createPlayer("a", 100, 100), createPlayer("b", 900, 100)), one(act(8)));
    expect([...actions]).toEqual([["a", { accepted: 0, onCooldown: 0, whileDead: 0 }]]);
    const unknown = advancePlayerWithActions(state, "ghost", act(ALL));
    expect(unknown.state).toBe(state);
    expect(unknown.actions.size).toBe(0);
  });
});

describe("dash (S3-T03)", () => {
  /** Plays `inputs`, one per step, and returns the player after each. */
  const play = (state: GameState, inputs: PlayerInput[]) =>
    inputs.map((input) => {
      state = step(state, one(input));
      return only(state);
    });

  it("moves at DASH_SPEED for DASH_TICKS inputs, starting at once, then normally again", () => {
    const track = play(arena(createPlayer("a", 400, 450)), [act(ACTION_DASH, { move: right }), ...Array(DASH_TICKS).fill(act(0, { move: right }))]);
    const xs = track.map((p) => p.x);
    expect(xs.slice(0, DASH_TICKS)).toEqual(Array.from({ length: DASH_TICKS }, (_, i) => 400 + (i + 1) * DASH_SPEED));
    expect(xs[DASH_TICKS]).toBe(400 + DASH_TICKS * DASH_SPEED + PLAYER_SPEED);
    expect(track.map((p) => p.dashTicksLeft)).toEqual([4, 3, 2, 1, 0, 0]);
  });

  it("keeps its direction whatever keys are pressed, while the aim follows the input", () => {
    const track = play(arena(createPlayer("a", 400, 450)), [act(ACTION_DASH, { move: right }), act(0, { move: left, aim: 2 })]);
    expect(track[1]).toMatchObject({ x: 400 + 2 * DASH_SPEED, y: 450, aim: 2 });
  });

  it("goes just as far diagonally or with a weak analog input", () => {
    for (const move of [{ x: 1, y: -1 }, { x: 0.1, y: 0 }]) {
      const [p] = play(arena(createPlayer("a", 400, 450)), [act(ACTION_DASH, { move })]);
      expect(Math.sqrt((p!.x - 400) ** 2 + (p!.y - 450) ** 2)).toBeCloseTo(DASH_SPEED, 9);
    }
  });

  it("goes towards the aim when no movement key is held", () => {
    const [p] = play(arena(createPlayer("a", 400, 450)), [act(ACTION_DASH, { aim: Math.PI / 2 })]);
    expect(p!.x).toBeCloseTo(400, 9);
    expect(p!.y).toBeCloseTo(450 + DASH_SPEED, 9);
  });

  it("waits for the player's next input: a tick without one neither moves them nor uses the dash up", () => {
    const started = step(arena(createPlayer("a", 400, 450)), one(act(ACTION_DASH, { move: right })));
    const waited = step(started);
    expect(only(waited)).toMatchObject({ x: 400 + DASH_SPEED, vx: 0, dashTicksLeft: DASH_TICKS - 1 });
    expect(only(step(waited, one(act(0)))).x).toBe(400 + 2 * DASH_SPEED);
  });

  it("works the same through advancePlayer, one dash step per input", () => {
    const start = arena(createPlayer("a", 400, 450));
    const dash = act(ACTION_DASH, { move: right });
    expect(advancePlayer(start, "a", dash).players[0]!.x).toBe(400 + DASH_SPEED);
    expect(only(advancePlayer(step(start, one(dash)), "a", act(0))).x).toBe(400 + 2 * DASH_SPEED);
  });

  it("stops at the arena wall (R85-11)", () => {
    const track = play(arena(createPlayer("a", ARENA_WIDTH - PLAYER_RADIUS - 45, 450)), [act(ACTION_DASH, { move: right }), act(0), act(0)]);
    expect(track.map((p) => p.x)).toEqual([ARENA_WIDTH - PLAYER_RADIUS - 15, ARENA_WIDTH - PLAYER_RADIUS, ARENA_WIDTH - PLAYER_RADIUS]);
  });

  it("pushes another player ahead instead of passing through them (R85-11)", () => {
    let state = arena(createPlayer("a", 400, 450), createPlayer("b", 445, 450));
    state = step(state, one(act(ACTION_DASH, { move: right })));
    for (let i = 1; i < DASH_TICKS; i++) state = step(state, one(act(0)));
    const [a, b] = state.players;
    expect(b!.x - a!.x).toBeCloseTo(2 * PLAYER_RADIUS, 6);
    expect(b!.x).toBeGreaterThan(445);
  });

  it("two players dashing at each other collide and never swap places, from any distance", () => {
    expect(DASH_SPEED).toBeLessThan(2 * PLAYER_RADIUS); // what moveAndCollide relies on
    for (let gap = 2 * PLAYER_RADIUS; gap <= 2 * PLAYER_RADIUS + 2 * DASH_SPEED; gap += 1) {
      let state = arena(createPlayer("a", 800 + gap, 450), createPlayer("b", 800, 450));
      const start = new Map([["a", act(ACTION_DASH, { move: left })], ["b", act(ACTION_DASH, { move: right })]]);
      const hold = new Map([["a", act(0)], ["b", act(0)]]);
      for (let i = 0; i < DASH_TICKS; i++) {
        state = step(state, i === 0 ? start : hold);
        expect(state.players[0]!.x - state.players[1]!.x).toBeGreaterThan(2 * PLAYER_RADIUS - 1e-6);
      }
    }
  });
});

describe("the laser's hit test (S3-T02)", () => {
  const origin = { x: 100, y: 100 };
  const target = (id: string, x: number, y: number): Hitbox => ({ id, x, y, radius: PLAYER_RADIUS });
  const hits = (aim: number, ...targets: Hitbox[]) => castLaser(origin, aim, targets)?.id;

  it("hits along the aim only, y growing downwards", () => {
    expect(hits(0, target("t", 300, 100))).toBe("t");
    expect(hits(Math.PI, target("t", 300, 100))).toBeUndefined();
    expect(hits(Math.PI / 2, target("t", 100, 300))).toBe("t");
    expect(hits(-Math.PI / 2, target("t", 100, 300))).toBeUndefined();
    expect(hits(0)).toBeUndefined();
  });

  it("counts touching the edge at the side, and nothing beyond it (R85-08)", () => {
    expect(hits(0, target("t", 300, 100 + PLAYER_RADIUS))).toBe("t");
    expect(hits(0, target("t", 300, 100 + PLAYER_RADIUS + 1e-6))).toBeUndefined();
  });

  it("reaches exactly LASER_RANGE, measured to the target's edge (R85-08)", () => {
    const limit = 100 + LASER_RANGE + PLAYER_RADIUS;
    expect(hits(0, target("t", limit, 100))).toBe("t");
    expect(hits(0, target("t", limit + 1e-6, 100))).toBeUndefined();
    expect(castLaser(origin, 0, [target("t", 300, 100)], 100)).toBeUndefined();
  });

  it("hits a target it overlaps, whatever the direction (R85-08)", () => {
    for (const aim of [0, 2, Math.PI]) expect(hits(aim, target("t", 100 + PLAYER_RADIUS, 100))).toBe("t");
    expect(hits(1, target("t", 100, 100))).toBe("t");
  });

  it("hits only the nearest target, in whatever order they are listed (R85-07)", () => {
    const [near, far] = [target("near", 200, 110), target("far", 300, 100)];
    expect(hits(0, near, far)).toBe("near");
    expect(hits(0, far, near)).toBe("near");
    expect(hits(0, target("first", 300, 110), target("second", 300, 90))).toBe("first");
  });

  it("hits nothing with an aim that is not a number", () => {
    expect(hits(Number.NaN, target("t", 300, 100))).toBeUndefined();
  });

  it("changes neither the origin nor the targets", () => {
    const targets = Object.freeze([Object.freeze(target("t", 300, 100))]);
    expect(castLaser(Object.freeze({ ...origin }), 0, targets)).toBe(targets[0]);
    expect(hitboxOf(createPlayer("a", 5, 6))).toEqual(target("a", 5, 6));
  });
});

describe("HP, damage and death (S3-T01)", () => {
  const start = arena(createPlayer("a", 400, 450), createPlayer("b", 800, 450));

  it("takes the damage off one player's HP and changes nothing else", () => {
    const next = damagePlayer(start, "a", LASER_DAMAGE);
    expect(next).toEqual({ ...start, players: [{ ...start.players[0]!, hp: MAX_HP - LASER_DAMAGE }, start.players[1]] });
    expect(next.players[1]).toBe(start.players[1]);
  });

  it("kills at 0 HP, never goes below, and then ignores further damage", () => {
    const exact = damagePlayer(start, "a", MAX_HP);
    expect(only(exact)).toMatchObject({ hp: 0, alive: false });
    expect(only(damagePlayer(start, "a", MAX_HP + 50))).toMatchObject({ hp: 0, alive: false });
    expect(only(damagePlayer(start, "a", MAX_HP - 1))).toMatchObject({ hp: 1, alive: true });
    expect(damagePlayer(exact, "a", 10)).toBe(exact);
    expect(damagePlayer(start, "ghost", 10)).toBe(start);
  });

  it("a shield blocks all damage for exactly SHIELD_TICKS ticks", () => {
    let state = step(start, one(act(ACTION_SHIELD)));
    let blocked = 0;
    while (damagePlayer(state, "a", 10) === state) {
      expect(isShielded(only(state), state.tick)).toBe(true);
      blocked++;
      state = step(state);
    }
    expect(blocked).toBe(SHIELD_TICKS);
    expect(only(damagePlayer(state, "a", 10)).hp).toBe(MAX_HP - 10);
  });

  it("a dead player can't act, move, dash or turn, but is still in the way (S3 AC5)", () => {
    const dashing = step(start, one(act(ACTION_DASH, { move: right })));
    const dead = damagePlayer(dashing, "a", MAX_HP);
    expect(only(dead)).toMatchObject({ alive: false, vx: 0, dashTicksLeft: 0 });
    const { state, actions } = stepWithActions(dead, one(act(ALL, { move: right, aim: 1 })));
    expect(actions.get("a")).toEqual({ accepted: 0, onCooldown: 0, whileDead: ALL });
    expect(only(state)).toEqual(only(dead));

    const { x, y } = only(dead);
    const bumped = step(arena(only(dead), createPlayer("b", x + 45, y)), new Map([["b", act(0, { move: left })]]));
    expect(bumped.players[1]!.x - bumped.players[0]!.x).toBeCloseTo(2 * PLAYER_RADIUS, 9);
  });

  it("every combat field is part of the state hash", () => {
    const changes: Array<Partial<PlayerState>> = [
      { hp: 99 },
      { alive: false },
      { fireReadyAt: 1 },
      { dashReadyAt: 1 },
      { shieldReadyAt: 1 },
      { shieldUntil: 1 },
      { dashTicksLeft: 1 },
      { dashX: 1 },
      { dashY: 1 },
    ];
    const hashes = changes.map((change) => hashState(arena({ ...start.players[0]!, ...change }, start.players[1]!)));
    expect(new Set([...hashes, hashState(start)]).size).toBe(changes.length + 1);
  });
});
