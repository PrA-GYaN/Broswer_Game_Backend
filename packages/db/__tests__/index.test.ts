import { describe, expect, it } from "vitest";
import { createPool } from "../src/index.js";

describe("db skeleton", () => {
  it("creates a pool without connecting", async () => {
    const pool = createPool("postgres://u:p@127.0.0.1:1/none");
    expect(pool.totalCount).toBe(0);
    await pool.end();
  });
});
