/** How bots turn their view and hold their aim: like a hand on a mouse, not from one tick to the next. */
import { describe, expect, it } from "vitest";
import { STEADY, drifting, errorAt, turned, wrapAngle, type Drift } from "../src/motion.js";

/** The view after each tick of a turn, up to where it wants to be. */
function turn(from: number, to: number): number[] {
  const views = [from];
  while (views.at(-1) !== to && views.length < 100) views.push(turned(views.at(-1)!, to));
  return views;
}
const steps = (views: readonly number[]) => views.slice(1).map((view, i) => Math.abs(wrapAngle(view - views[i]!)));

describe("a turn", () => {
  it("follows somebody who runs past at once", () => {
    expect(turned(1, 1.05)).toBe(1.05);
    expect(turned(1, 0.95)).toBe(0.95);
    // Across a step from a small angle to a large one it doesn't get slower.
    expect(turned(0, 0.0701)).toBeGreaterThan(0.07);
  });

  it("takes several ticks if it is a large one, slows down towards the end, and then is exactly there", () => {
    const views = turn(0, 2);
    expect(views.at(-1)).toBe(2);
    expect(views.length).toBeGreaterThan(6);
    expect(views.length).toBeLessThan(16);
    const taken = steps(views);
    expect(Math.max(...taken)).toBeCloseTo(0.4, 9);
    for (let i = 1; i < taken.length - 1; i++) expect(taken[i]).toBeLessThanOrEqual(taken[i - 1]! + 1e-9);
    for (let i = 1; i < views.length; i++) expect(views[i]).toBeGreaterThan(views[i - 1]!);
  });

  it("goes the short way round, across the angle where the numbers start again", () => {
    const views = turn(3, -3);
    expect(steps(views).reduce((a, b) => a + b)).toBeCloseTo(2 * Math.PI - 6, 9);
    for (const view of views) expect(Math.abs(view)).toBeLessThanOrEqual(Math.PI);
  });
});

describe("the error of an aim", () => {
  const errors = [{ yaw: 0.5, pitch: -0.1 }, { yaw: -0.5, pitch: 0.2 }, { yaw: 0.4, pitch: 0 }];

  it("wanders from one shot to the next without a jump, and is where it should be for the shot", () => {
    let drift: Drift = STEADY;
    let last = errorAt(drift, 0);
    for (let shot = 0; shot < errors.length; shot++) {
      const [fired, next] = [100 + 20 * shot, 100 + 20 * (shot + 1)];
      drift = drifting(drift, errors[shot]!, fired, next);
      for (let tick = fired; tick <= next; tick++) {
        const error = errorAt(drift, tick);
        // Evenly spread it would be 0.05 a tick. All at once it would be 1.
        expect(Math.abs(error.yaw - last.yaw)).toBeLessThan(0.08);
        last = error;
      }
      expect(last.yaw).toBeCloseTo(errors[shot]!.yaw, 9);
      expect(last.pitch).toBeCloseTo(errors[shot]!.pitch, 9);
    }
    expect(errorAt(drift, 1_000)).toEqual(last);
  });

  it("goes on to the error it has while a fast gun fires, and has at least 10 ticks for it", () => {
    const first = drifting(STEADY, errors[0]!, 100, 104);
    expect(errorAt(first, 104).yaw).toBeLessThan(errors[0]!.yaw);
    expect(errorAt(first, 110)).toEqual(errors[0]);
    expect(drifting(first, errors[1]!, 104, 108)).toBe(first);
    expect(drifting(first, errors[1]!, 110, 114)).toMatchObject({ from: errors[0], to: errors[1], since: 110 });
  });
});
