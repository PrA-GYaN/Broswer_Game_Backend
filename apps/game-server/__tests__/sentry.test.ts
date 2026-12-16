import { describe, expect, it } from "vitest";
import { releaseFrom, sentryOptions } from "../src/sentry.js";

const DSN = "https://public@o0.ingest.sentry.io/0";

describe("Sentry options (OBS-02)", () => {
  it("leaves Sentry off without a DSN", () => {
    expect(sentryOptions({ NODE_ENV: "production", SENTRY_DSN: undefined, SENTRY_RELEASE: undefined, RENDER_GIT_COMMIT: "abc123" })).toBeUndefined();
  });

  it("tags events with the deployed git SHA and the environment", () => {
    expect(sentryOptions({ NODE_ENV: "production", SENTRY_DSN: DSN, SENTRY_RELEASE: undefined, RENDER_GIT_COMMIT: "abc123" })).toMatchObject({
      dsn: DSN,
      release: "abc123",
      environment: "production",
    });
  });

  it("lets SENTRY_RELEASE override the git SHA", () => {
    expect(releaseFrom({ SENTRY_RELEASE: "v1.2.3", RENDER_GIT_COMMIT: "abc123" })).toBe("v1.2.3");
    expect(releaseFrom({ SENTRY_RELEASE: undefined, RENDER_GIT_COMMIT: undefined })).toBeUndefined();
  });
});
