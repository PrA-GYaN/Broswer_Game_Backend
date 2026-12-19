import { defineConfig } from "vitest/config";

// `pnpm test` runs with --coverage. Movement and collisions must keep 100 %
// branch (and line) coverage (R30-07-00): CI's unit job fails if they drop.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text"],
      thresholds: {
        "src/move.ts": { 100: true },
        "src/collision.ts": { 100: true },
      },
    },
  },
});
