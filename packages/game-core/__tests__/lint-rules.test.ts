/**
 * The determinism lint rules (S1-T04) really reject each banned API.
 *
 * Lints snippets as if they were files in packages/game-core/src, using this
 * package's own eslint.config.js, the same config `pnpm lint` runs in CI.
 */
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: packageDir });

async function errors(code: string, file = "src/lint-probe.ts"): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${packageDir}${file}` });
  return (result?.messages ?? []).filter((m) => m.severity === 2).map((m) => m.ruleId ?? m.message);
}

describe("game-core lint rules (S1-T04)", () => {
  it.each([
    ["Math.random", "export const r = Math.random();", "no-restricted-properties"],
    ["destructured Math.random", "const { random } = Math;\nexport const r = random();", "no-restricted-properties"],
    ["Date.now", "export const t = Date.now();", "no-restricted-properties"],
    ["new Date()", "export const t = new Date();", "no-restricted-globals"],
    ["performance.now", "export const t = performance.now();", "no-restricted-properties"],
    ["a node:* import", 'import { readFileSync } from "node:fs";\nexport const f = readFileSync;', "@typescript-eslint/no-restricted-imports"],
    ["a bare Node built-in import", 'import { join } from "path";\nexport const j = join;', "@typescript-eslint/no-restricted-imports"],
    ["a Node built-in subpath import", 'import { readFile } from "fs/promises";\nexport const r = readFile;', "@typescript-eslint/no-restricted-imports"],
    ["a re-export from node:*", 'export * from "node:os";', "@typescript-eslint/no-restricted-imports"],
    ["a dynamic import", 'export const m = import("node:fs");', "no-restricted-syntax"],
    ["the DOM document", 'export const el = document.getElementById("x");', "no-restricted-globals"],
    ["the DOM window", "export const w = window.innerWidth;", "no-restricted-globals"],
    ["localStorage", 'export const v = localStorage.getItem("k");', "no-restricted-globals"],
    ["requestAnimationFrame", "requestAnimationFrame(() => undefined);", "no-restricted-globals"],
    ["Node process", "export const e = process.env.SEED;", "no-restricted-globals"],
    ["Node Buffer", "export const b = Buffer.from([]);", "no-restricted-globals"],
    ["setTimeout", "setTimeout(() => undefined, 1);", "no-restricted-globals"],
    ["crypto", "export const id = crypto.randomUUID();", "no-restricted-globals"],
    ["console", 'console.log("tick");', "no-restricted-globals"],
    ["globalThis", "export const g = globalThis;", "no-restricted-globals"],
    ["localeCompare", 'export const c = "a".localeCompare("b");', "no-restricted-properties"],
  ])("rejects %s", async (_api, code, rule) => {
    expect(await errors(code)).toContain(rule);
  });

  it("accepts pure simulation code: Math, typed arrays and the seeded RNG", async () => {
    const code = [
      'import { nextRandom } from "./rng.js";',
      "export function f(seed: number): number {",
      "  const view = new DataView(new ArrayBuffer(8));",
      "  view.setFloat64(0, Math.sqrt(2), true);",
      "  const [value] = nextRandom({ seed });",
      "  return Math.min(Math.PI, value * Math.imul(3, 5)) + view.getUint8(0);",
      "}",
    ].join("\n");
    expect(await errors(code)).toEqual([]);
  });

  it("applies to src only: tests may use Node APIs", async () => {
    expect(await errors('import { readFileSync } from "node:fs";\nexport const n = Date.now() + readFileSync.length;', "__tests__/probe.test.ts")).toEqual([]);
  });
});
