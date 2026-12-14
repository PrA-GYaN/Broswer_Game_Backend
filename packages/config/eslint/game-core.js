// Determinism rules for packages/game-core (SRS §6 "Key rules for game-core").
import base from "./base.js";

const banned = "game-core must be deterministic and free of I/O (SRS §6).";

export default [
  ...base,
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random", message: `Math.random is banned. Use the seeded RNG. ${banned}` },
        { object: "Date", property: "now", message: `Date.now is banned. Use the fixed timestep. ${banned}` },
        { object: "performance", property: "now", message: `performance.now is banned. ${banned}` },
      ],
      "no-restricted-globals": [
        "error",
        { name: "window", message: banned },
        { name: "document", message: banned },
        { name: "process", message: banned },
      ],
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["node:*"], message: banned }] },
      ],
    },
  },
];
