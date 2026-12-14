import type { NextConfig } from "next";
import { parseEnv, webDeployEnvSchema } from "@arena/config/env";
import { gameServerHttpUrl } from "./lib/game-server-url";

/**
 * Deployed builds (Vercel preview/production, or REQUIRE_DEPLOY_ENV=1) must have
 * their required variables set; otherwise the build, and so the deployment,
 * fails with an explicit configuration error (R85-03).
 */
const isDeployBuild = Boolean(process.env.VERCEL_ENV) || process.env.REQUIRE_DEPLOY_ENV === "1";
if (isDeployBuild && process.env.NEXT_PHASE !== "phase-development-server") {
  parseEnv(webDeployEnvSchema, "web");
}

const gameServerOrigin = gameServerHttpUrl(process.env.NEXT_PUBLIC_GAME_SERVER_URL);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // HTTPS only (SEC-01, R40-05). Vercel already redirects HTTP to HTTPS.
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          ...(gameServerOrigin
            ? [{ key: "Link", value: `<${gameServerOrigin}>; rel=preconnect` }]
            : []),
        ],
      },
    ];
  },
};

export default nextConfig;
