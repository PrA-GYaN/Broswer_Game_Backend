import { describe, expect, it } from "vitest";
import { createState, hashState, step } from "../src/index.js";

function run(seed: number, ticks: number): string {
  let s = createState(seed);
  for (let i = 0; i < ticks; i++) s = step(s);
  return hashState(s);
}

describe("determinism (placeholder, SRS §12)", () => {
  it("same seed and inputs always produce the same state hash", () => {
    expect(run(42, 1000)).toBe(run(42, 1000));
  });

  it("different seeds diverge", () => {
    expect(run(1, 100)).not.toBe(run(2, 100));
  });
});
