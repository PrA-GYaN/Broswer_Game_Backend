import { defineConfig } from "vitest/config";

// `pnpm test` runs with --coverage. Movement, collisions, combat, the match rules and the 3D world must keep 100 %
// branch (and line) coverage (R30-07-00): CI's unit job fails if they drop.
export default defineConfig({
  test: {
    // Loading ESLint and the 1-million-tick run take seconds under coverage on a busy machine.
    testTimeout: 20_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text"],
      thresholds: {
        "src/move.ts": { 100: true },
        "src/collision.ts": { 100: true },
        "src/combat.ts": { 100: true },
        "src/bullets.ts": { 100: true },
        "src/zone.ts": { 100: true },
        "src/pickups.ts": { 100: true },
        "src/match.ts": { 100: true },
        "src/world3d/*.ts": { 100: true },
      },
    },
  },
});
