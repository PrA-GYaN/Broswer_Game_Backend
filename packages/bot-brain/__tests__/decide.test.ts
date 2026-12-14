import { describe, expect, it } from "vitest";
import { decide } from "../src/index.js";

describe("bot-brain skeleton", () => {
  it("returns an input for the given bot", () => {
    expect(decide({}, "bot-1").botId).toBe("bot-1");
  });
});
