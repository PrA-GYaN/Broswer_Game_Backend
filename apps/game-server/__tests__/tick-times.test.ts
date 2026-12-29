/** The tick times that /stats shows (NFR-08). */
import { describe, expect, it } from "vitest";
import { TickTimes } from "../src/stats/tickTimes.js";

describe("tick times", () => {
  it("are summed up by nearest rank", () => {
    const times = new TickTimes();
    expect(times.summary()).toEqual({ ticks: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 });
    for (let ms = 100; ms > 0; ms--) times.add(ms);
    expect(times.summary()).toEqual({ ticks: 100, p50Ms: 50, p95Ms: 95, maxMs: 100 });
  });

  it("are those of the last ticks only, so that a long-running server keeps no more", () => {
    const times = new TickTimes(10);
    for (let ms = 1; ms <= 25; ms++) times.add(ms);
    expect(times.summary()).toEqual({ ticks: 25, p50Ms: 20, p95Ms: 25, maxMs: 25 });
  });

  it("are measured in real time", () => {
    const times = new TickTimes();
    times.measure(() => {
      const until = performance.now() + 5;
      while (performance.now() < until);
    });
    expect(times.summary().maxMs).toBeGreaterThanOrEqual(5);
  });
});
