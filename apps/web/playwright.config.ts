/**
 * End-to-end harness (S0-T06, SRS §12). Runs against a stack started inside CI
 * (or locally): Postgres + Redis from infra/docker-compose.yml, the game server
 * on :2567 and `next start` on :3000. No paid staging environment (CI-02).
 *
 * Set E2E_START_SERVERS=1 to let Playwright start both apps itself.
 */
import { defineConfig, devices } from "@playwright/test";

const WEB_URL = process.env.E2E_WEB_URL ?? "http://localhost:3000";
const startServers = process.env.E2E_START_SERVERS === "1";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: WEB_URL,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: startServers
    ? [
        {
          command: "pnpm --filter @arena/game-server start",
          url: "http://localhost:2567/healthz",
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
        {
          command: "pnpm --filter @arena/web start",
          url: `${WEB_URL}/api/health`,
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
      ]
    : undefined,
});
