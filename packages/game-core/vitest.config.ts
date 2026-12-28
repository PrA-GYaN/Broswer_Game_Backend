import { defineConfig } from "vitest/config";

// `pnpm test` runs with --coverage. Movement, collisions and combat must keep 100 %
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
      },
    },
  },
});
