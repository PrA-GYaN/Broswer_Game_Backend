import { describe, expect, it } from "vitest";
import { helloMessageSchema } from "../src/index.js";

describe("protocol skeleton", () => {
  it("rejects unknown fields (strict schemas, SRS §15)", () => {
    expect(helloMessageSchema.safeParse({ greeting: "hi" }).success).toBe(true);
    expect(helloMessageSchema.safeParse({ greeting: "hi", extra: 1 }).success).toBe(false);
  });
});
