import { describe, expect, it } from "vitest";
import { LOAD_TEST_DEFAULTS } from "../src/index.js";

describe("bots skeleton", () => {
  it("defaults to 2 processes (SRS §11)", () => {
    expect(LOAD_TEST_DEFAULTS.processes).toBe(2);
  });
});
