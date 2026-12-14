import { describe, expect, it } from "vitest";
import { CLIENT_PROTOCOL_VERSION, DEFAULT_INTERP_DELAY_MS } from "../src/index.js";

describe("game-client skeleton", () => {
  it("shares the protocol version", () => {
    expect(CLIENT_PROTOCOL_VERSION).toBe(0);
    expect(DEFAULT_INTERP_DELAY_MS).toBe(120);
  });
});
