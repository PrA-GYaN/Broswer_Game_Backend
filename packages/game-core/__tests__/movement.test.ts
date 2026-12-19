import { describe, expect, it } from "vitest";
import { PLAYER_SPEED, movePlayer, type PlayerInput, type PlayerState } from "../src/index.js";

const player: PlayerState = Object.freeze({ id: "a", x: 100, y: 200, vx: 0, vy: 0, aim: 0.5 });

const input = (x: number, y: number, aim = 0): PlayerInput => ({ move: { x, y }, aim, actions: 0 });

describe("movePlayer (S1-T05)", () => {
  it("stands still with no direction, and takes the new aim", () => {
    expect(movePlayer(player, input(0, 0, 1))).toEqual({ id: "a", x: 100, y: 200, vx: 0, vy: 0, aim: 1 });
  });

  it.each([
    ["D (right)", 1, 0, 100 + PLAYER_SPEED, 200],
    ["A (left)", -1, 0, 100 - PLAYER_SPEED, 200],
    ["W (up, y grows downwards)", 0, -1, 100, 200 - PLAYER_SPEED],
    ["S (down)", 0, 1, 100, 200 + PLAYER_SPEED],
  ])("moves %s by PLAYER_SPEED per tick", (_key, x, y, expectedX, expectedY) => {
    const moved = movePlayer(player, input(x, y));
    expect(moved).toMatchObject({ x: expectedX, y: expectedY, vx: x * PLAYER_SPEED, vy: y * PLAYER_SPEED });
  });

  it("caps a diagonal at full speed instead of √2 × speed", () => {
    const moved = movePlayer(player, input(1, -1));
    expect(Math.sqrt(moved.vx ** 2 + moved.vy ** 2)).toBeCloseTo(PLAYER_SPEED, 12);
    expect(moved.vx).toBeCloseTo(PLAYER_SPEED / Math.SQRT2, 12);
    expect(moved.vy).toBeCloseTo(-PLAYER_SPEED / Math.SQRT2, 12);
    expect(moved.x).toBe(player.x + moved.vx);
    expect(moved.y).toBe(player.y + moved.vy);
  });

  it("keeps partial (analog) input below full speed", () => {
    expect(movePlayer(player, input(0.5, 0))).toMatchObject({ x: 100 + PLAYER_SPEED / 2, vx: PLAYER_SPEED / 2, vy: 0 });
  });

  it("treats a NaN or infinite axis as 0", () => {
    expect(movePlayer(player, input(Number.NaN, Number.POSITIVE_INFINITY))).toMatchObject({ x: 100, y: 200, vx: 0, vy: 0 });
  });

  it("accepts an aim of exactly -π or π (R85-01)", () => {
    expect(movePlayer(player, input(0, 0, Math.PI)).aim).toBe(Math.PI);
    expect(movePlayer(player, input(0, 0, -Math.PI)).aim).toBe(-Math.PI);
  });

  it("clamps an out-of-range aim to [-π, π]", () => {
    expect(movePlayer(player, input(0, 0, 4)).aim).toBe(Math.PI);
    expect(movePlayer(player, input(0, 0, -4)).aim).toBe(-Math.PI);
  });

  it("keeps the previous aim when the new one is not a finite number", () => {
    expect(movePlayer(player, input(0, 0, Number.NaN)).aim).toBe(0.5);
  });

  it("is pure: the same arguments give the same result and nothing is mutated", () => {
    const frozenInput = Object.freeze({ move: Object.freeze({ x: 1, y: 1 }), aim: 2, actions: 7 });
    const first = movePlayer(player, frozenInput);
    expect(movePlayer(player, frozenInput)).toEqual(first);
    expect(first).not.toBe(player);
    expect(player).toEqual({ id: "a", x: 100, y: 200, vx: 0, vy: 0, aim: 0.5 });
  });
});
