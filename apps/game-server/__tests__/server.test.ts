import { describe, expect, it } from "vitest";
import { createFlyReplayHandler, targetFromUrl } from "../src/fly-routing.js";

const lookup = (map: Record<string, string>) => ({
  machineFor: async (processId: string) => map[processId],
});

const upgrade = (path: string, headers: Record<string, string> = {}) =>
  new Request(`http://arena.fly.dev${path}`, { headers: { upgrade: "websocket", ...headers } });

const ctx = { ip: undefined, headers: new Headers() };

describe("fly-replay routing (Spike Q1)", () => {
  it("parses the Colyseus /{processId}/{roomId} path", () => {
    expect(targetFromUrl(new URL("http://x/procA/room1?sessionId=s"))).toEqual({
      processId: "procA",
      forced: undefined,
    });
  });

  it("is disabled outside Fly", () => {
    expect(createFlyReplayHandler(undefined, lookup({}))).toBeUndefined();
  });

  it("replays the upgrade to the machine that owns the process", async () => {
    const handler = createFlyReplayHandler("aaaa1111", lookup({ procB: "bbbb2222" }))!;
    const res = await handler(upgrade("/procB/room1"), ctx);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).headers.get("fly-replay")).toBe("instance=bbbb2222");
  });

  it("lets the upgrade through when it already reached the right machine", async () => {
    const handler = createFlyReplayHandler("aaaa1111", lookup({ procA: "aaaa1111" }))!;
    expect(await handler(upgrade("/procA/room1"), ctx)).toBeUndefined();
  });

  it("never replays an already-replayed request", async () => {
    const handler = createFlyReplayHandler("aaaa1111", lookup({ procB: "bbbb2222" }))!;
    expect(await handler(upgrade("/procB/room1", { "fly-replay-src": "instance=x" }), ctx)).toBeUndefined();
  });

  it("honours ?fly_instance= and rejects malformed ids (header injection)", async () => {
    const handler = createFlyReplayHandler("aaaa1111", lookup({}))!;
    const ok = await handler(upgrade("/x/y?fly_instance=cccc3333"), ctx);
    expect((ok as Response).headers.get("fly-replay")).toBe("instance=cccc3333");
    expect(await handler(upgrade("/x/y?fly_instance=evil%0d%0aset-cookie"), ctx)).toBeUndefined();
  });
});
