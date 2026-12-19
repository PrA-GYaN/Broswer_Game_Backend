import { describe, expect, it } from "vitest";
import { ARENA_HEIGHT, ARENA_WIDTH, PLAYER_RADIUS, resolveCollisions, type PlayerState } from "../src/index.js";

const at = (id: string, x: number, y: number): PlayerState => Object.freeze({ id, x, y, vx: 0, vy: 0, aim: 0 });

const distance = (a: PlayerState, b: PlayerState) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);

describe("resolveCollisions (S1-T05)", () => {
  it("returns an empty list for an empty arena", () => {
    expect(resolveCollisions([])).toEqual([]);
  });

  it("leaves players that do not overlap untouched (same objects)", () => {
    const players = [at("a", 100, 100), at("b", 300, 100)];
    const resolved = resolveCollisions(players);
    expect(resolved[0]).toBe(players[0]);
    expect(resolved[1]).toBe(players[1]);
  });

  it("does not push players that exactly touch", () => {
    const players = [at("a", 100, 100), at("b", 100 + 2 * PLAYER_RADIUS, 100)];
    expect(resolveCollisions(players)).toEqual(players);
  });

  it("pushes an overlapping pair apart, half each, along the line between them", () => {
    const [a, b] = resolveCollisions([at("a", 100, 100), at("b", 110, 100)]);
    expect(distance(a!, b!)).toBeCloseTo(2 * PLAYER_RADIUS, 9);
    // Equal pushes keep the midpoint and the vertical position.
    expect((a!.x + b!.x) / 2).toBeCloseTo(105, 9);
    expect(a!.y).toBe(100);
    expect(b!.y).toBe(100);
    expect(a!.x).toBeLessThan(b!.x);
  });

  it("separates a diagonal overlap along the diagonal", () => {
    const [a, b] = resolveCollisions([at("a", 500, 500), at("b", 510, 510)]);
    expect(distance(a!, b!)).toBeCloseTo(2 * PLAYER_RADIUS, 9);
    expect(b!.x - a!.x).toBeCloseTo(b!.y - a!.y, 9);
  });

  it("splits two players on the same spot along x", () => {
    const [a, b] = resolveCollisions([at("a", 400, 400), at("b", 400, 400)]);
    expect(a).toMatchObject({ x: 400 - PLAYER_RADIUS, y: 400 });
    expect(b).toMatchObject({ x: 400 + PLAYER_RADIUS, y: 400 });
  });

  it("separates a cluster of three players", () => {
    const resolved = resolveCollisions([at("a", 600, 400), at("b", 615, 400), at("c", 630, 400)]);
    for (let i = 0; i < resolved.length; i++) {
      for (let j = i + 1; j < resolved.length; j++) {
        expect(distance(resolved[i]!, resolved[j]!)).toBeGreaterThan(2 * PLAYER_RADIUS - 0.5);
      }
    }
  });

  it.each([
    ["left", -50, 300, PLAYER_RADIUS, 300],
    ["right", ARENA_WIDTH + 50, 300, ARENA_WIDTH - PLAYER_RADIUS, 300],
    ["top", 300, -50, 300, PLAYER_RADIUS],
    ["bottom", 300, ARENA_HEIGHT + 50, 300, ARENA_HEIGHT - PLAYER_RADIUS],
    ["top-left corner", -10, -10, PLAYER_RADIUS, PLAYER_RADIUS],
  ])("keeps a player past the %s edge inside the arena", (_edge, x, y, expectedX, expectedY) => {
    const [p] = resolveCollisions([at("a", x, y)]);
    expect(p).toMatchObject({ x: expectedX, y: expectedY });
  });

  it("keeps a pair stacked on a wall inside the arena and separates them within a few ticks", () => {
    let players: PlayerState[] = [at("a", PLAYER_RADIUS, 300), at("b", PLAYER_RADIUS, 300)];
    for (let tick = 0; tick < 3; tick++) {
      players = resolveCollisions(players);
      for (const p of players) expect(p.x).toBeGreaterThanOrEqual(PLAYER_RADIUS);
    }
    expect(distance(players[0]!, players[1]!)).toBeGreaterThan(2 * PLAYER_RADIUS - 0.05);
  });

  it("keeps velocity, aim and id, and does not mutate its input", () => {
    const moving = Object.freeze({ id: "a", x: 100, y: 100, vx: 3, vy: -4, aim: 1 });
    const players = Object.freeze([moving, at("b", 105, 100)]);
    const [a] = resolveCollisions(players);
    expect(a).toMatchObject({ id: "a", vx: 3, vy: -4, aim: 1 });
    expect(players[0]).toEqual({ id: "a", x: 100, y: 100, vx: 3, vy: -4, aim: 1 });
  });

  it("is deterministic: the same players always resolve to the same positions", () => {
    const players = [at("a", 10, 10), at("b", 12, 11), at("c", 11, 30), at("d", 14, 9)];
    expect(resolveCollisions(players)).toEqual(resolveCollisions(players));
  });
});
