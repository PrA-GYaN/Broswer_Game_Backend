import { describe, expect, it } from "vitest";
import { gameServerHttpUrl } from "../lib/game-server-url";

describe("web skeleton", () => {
  it("derives the game server HTTPS origin from its WSS URL", () => {
    expect(gameServerHttpUrl("wss://arena-game.fly.dev")).toBe("https://arena-game.fly.dev");
    expect(gameServerHttpUrl("ws://localhost:2567")).toBe("http://localhost:2567");
    expect(gameServerHttpUrl("ftp://nope")).toBeUndefined();
    expect(gameServerHttpUrl(undefined)).toBeUndefined();
  });
});
