/**
 * Stands in for GitHub in tests of the sign-in (Sprint 6): requests this process would
 * send to GitHub are answered here instead. The code GitHub would hand to the browser
 * is the login of the person who signs in, so a test signs somebody in by opening
 * /api/auth/callback/github?code=<login>&state=<state>.
 *
 * The end-to-end tests load it into the game server from outside:
 *   NODE_OPTIONS="--import <path to this file>" with any GITHUB_CLIENT_ID and _SECRET.
 * It is not part of the build, so production can't load it.
 */
import { createHash } from "node:crypto";

const real = globalThis.fetch;
const json = (body) => Response.json(body);

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "github.com" && url.hostname !== "api.github.com") return real(input, init);
  if (url.pathname === "/login/oauth/access_token") {
    const code = new URLSearchParams(String(init.body)).get("code");
    return json({ access_token: `fake-${code}`, token_type: "bearer", scope: "read:user,user:email" });
  }
  const login = new Headers(init.headers).get("authorization").replace("Bearer fake-", "");
  const email = `${login}@example.test`;
  if (url.pathname === "/user/emails") return json([{ email, primary: true, verified: true }]);
  return json({ id: createHash("sha256").update(login).digest().readUInt32BE(0), login, name: login, email, avatar_url: null });
};
