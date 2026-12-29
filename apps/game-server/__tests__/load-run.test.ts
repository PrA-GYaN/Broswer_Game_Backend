/** The CPU check of the 3D mode (S8-T02) and the tick times that /stats shows. */
import { ARENA_3D } from "@pragyan0000/arena-game-core";
import { describe, expect, it } from "vitest";
import { LoadRun, LoadSimulation } from "../src/fps/loadRun.js";
import { createLogger } from "../src/logger.js";
import { TickTimes } from "../src/stats/tickTimes.js";

const logs: Array<Record<string, unknown>> = [];
const log = createLogger({}, { write: (line: string) => void logs.push(JSON.parse(line)) });

describe("tick times", () => {
  it("are summed up by nearest rank", () => {
    const times = new TickTimes();
    expect(times.summary()).toEqual({ ticks: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 });
    for (let ms = 100; ms > 0; ms--) times.add(ms);
    expect(times.summary()).toEqual({ ticks: 100, p50Ms: 50, p95Ms: 95, maxMs: 100 });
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

describe("the load", () => {
  it("is 8 players all over the map with many bullets in the air, that hit players and walls", () => {
    const sim = new LoadSimulation(1);
    const heights = new Set<number>();
    for (let t = 0; t < 1_800; t++) {
      sim.step();
      expect(sim.bodies).toHaveLength(8);
      for (const b of sim.bodies) if (b.grounded) heights.add(Math.round(b.y / 10) * 10);
    }
    expect(sim.counts.fired).toBeGreaterThan(4_000);
    expect(sim.counts.playersHit).toBeGreaterThan(100);
    expect(sim.counts.wallsHit).toBeGreaterThan(1_000);
    expect(sim.counts.mostBullets).toBeGreaterThan(50);
    for (const height of [0, 50, 100]) expect(heights).toContain(height);
  });

  it("is the same in every run", () => {
    const [a, b] = [new LoadSimulation(3), new LoadSimulation(3)];
    for (let t = 0; t < 300; t++) for (const sim of [a, b]) sim.step();
    expect([b.bodies, b.bullets, b.counts]).toEqual([a.bodies, a.bullets, a.counts]);
  });
});

describe("the run", () => {
  it("waits, runs all its ticks at 30 per second, keeps its report and logs it", async () => {
    const run = new LoadRun(log, 30);
    run.start(50);
    expect(run.report()).toMatchObject({ status: "waiting", ticks: 0, ticksPerSecond: 0, map: ARENA_3D.id, players: 8 });
    await expect.poll(() => run.report().status, { timeout: 5_000 }).toBe("finished");
    const report = run.report();
    expect(report).toMatchObject({ ticks: 30, ofTicks: 30 });
    expect(report.ticksPerSecond).toBeGreaterThan(20);
    expect(report.ticksPerSecond).toBeLessThan(40);
    expect(report.p95Ms).toBeGreaterThan(0);
    expect(logs).toContainEqual(expect.objectContaining({ msg: "3D load run ended", component: "fps", status: "finished", p95Ms: report.p95Ms }));
    run.stop();
    expect(run.report()).toEqual(report);
  });

  it("does nothing any more once it is stopped", async () => {
    const run = new LoadRun(log, 1_000);
    run.start(0);
    await expect.poll(() => run.report().ticks, { timeout: 5_000 }).toBeGreaterThan(2);
    run.stop();
    const { ticks } = run.report();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(run.report()).toMatchObject({ status: "stopped", ticks });
  });
});
