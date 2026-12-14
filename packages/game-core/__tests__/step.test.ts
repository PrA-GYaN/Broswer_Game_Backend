import { describe, expect, it } from "vitest";
import { TICK_MS, createState, step } from "../src/index.js";

describe("game-core skeleton", () => {
  it("advances one tick per step at 30 Hz", () => {
    expect(step(createState(7)).tick).toBe(1);
    expect(TICK_MS).toBeCloseTo(33.33, 1);
  });
});
