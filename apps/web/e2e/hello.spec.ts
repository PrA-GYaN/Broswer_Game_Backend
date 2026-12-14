/**
 * Placeholder end-to-end tests (S0-T06). They prove the whole local/CI stack is
 * wired: the web app serves a page, and the game server accepts a Colyseus join
 * through RedisPresence + RedisDriver.
 */
import { Client } from "@colyseus/sdk";
import { HELLO_ROOM } from "@arena/protocol";
import { expect, test } from "@playwright/test";

const GAME_SERVER_WS = process.env.E2E_GAME_SERVER_URL ?? "ws://localhost:2567";
const GAME_SERVER_HTTP = GAME_SERVER_WS.replace(/^ws/, "http");

test("the home page renders", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Hello from Project Arena" })).toBeVisible();
});

test("the web health endpoint responds", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ status: "ok" });
});

test("the game server is up with Redis connected", async ({ request }) => {
  const res = await request.get(`${GAME_SERVER_HTTP}/healthz`);
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ status: "ok", redis: true });
});

test("a client can join the hello room and exchange a message", async () => {
  const client = new Client(GAME_SERVER_WS);
  const room = await client.joinOrCreate(HELLO_ROOM);
  try {
    const reply = new Promise<{ reply: string }>((resolve) => room.onMessage("hello", resolve));
    room.send("hello", { greeting: "e2e" });
    await expect(reply).resolves.toMatchObject({ reply: "hello, e2e" });
  } finally {
    await room.leave();
  }
});
