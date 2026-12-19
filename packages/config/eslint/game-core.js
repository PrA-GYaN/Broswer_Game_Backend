// Determinism rules for packages/game-core (SRS §6 "Key rules for game-core", S1-T04).
//
// game-core runs the same simulation on the server and in the browser, so its
// source may not read the clock, draw unseeded random numbers, do I/O, or touch
// Node or DOM APIs. Every rule below is an error, so `pnpm lint` (a required CI
// job) fails when one of these APIs appears in packages/game-core/src.
// packages/game-core/__tests__/lint-rules.test.ts checks each ban.
import { builtinModules } from "node:module";
import globals from "globals";
import base from "./base.js";

const why = "game-core must be deterministic and free of I/O (SRS §6).";

// Globals that are not part of the ECMAScript language: everything a browser
// (DOM, timers, storage, network) or Node (process, Buffer, require, timers)
// adds on top of it.
const language = new Set(Object.keys(globals.builtin));
const domGlobals = Object.keys(globals.browser).filter((name) => !language.has(name));
const nodeGlobals = Object.keys(globals.node).filter((name) => !language.has(name) && !(name in globals.browser));

const restrictedGlobals = [
  { name: "globalThis", message: `globalThis reaches host APIs. ${why}` },
  { name: "Date", message: `Date reads the wall clock. Count ticks instead (TICK_MS). ${why}` },
  { name: "Intl", message: `Intl output depends on the machine's locale. ${why}` },
  ...domGlobals.map((name) => ({ name, message: `${name} is a browser (DOM) API. ${why}` })),
  ...nodeGlobals.map((name) => ({ name, message: `${name} is a Node API. ${why}` })),
];

// Node built-in modules, with and without the node: prefix (fs, node:fs, fs/promises, ...).
const bareBuiltins = builtinModules.filter((name) => !name.startsWith("node:") && !name.startsWith("_"));

/** @type {import("typescript-eslint").ConfigArray} */
export default [
  ...base,
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random", message: `Math.random is banned. Use the seeded RNG (nextRandom). ${why}` },
        { object: "Date", property: "now", message: `Date.now is banned. Use the fixed timestep (TICK_MS). ${why}` },
        { object: "performance", property: "now", message: `performance.now is banned. Use the fixed timestep (TICK_MS). ${why}` },
        { property: "localeCompare", message: `localeCompare depends on the machine's locale. Compare with < and >. ${why}` },
        { property: "toLocaleString", message: `toLocaleString depends on the machine's locale. ${why}` },
      ],
      "no-restricted-globals": ["error", ...restrictedGlobals],
      "no-restricted-imports": "off",
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: bareBuiltins.map((name) => ({ name, message: `${name} is a Node module. ${why}` })),
          patterns: [
            { group: ["node:*"], message: `node:* modules are banned. ${why}` },
            { group: bareBuiltins.map((name) => `${name}/*`), message: `Node modules are banned. ${why}` },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: "ImportExpression", message: `Dynamic import() is banned: it can load I/O at run time. ${why}` },
      ],
      "no-eval": "error",
      "no-new-func": "error",
      "no-implied-eval": "error",
    },
  },
];
