#!/usr/bin/env node
// Verifies the backend repository layout (SRS §6 minus the frontend, which lives in
// Broswer_Game_Frontend) (PLT-01, R80-01-00).
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;

const dirs = [
  "apps/game-server",
  "apps/game-server/scripts",
  "apps/bots",
  "packages/game-core",
  "packages/bot-brain",
  "packages/protocol",
  "packages/db",
  "packages/config",
  "infra",
  "infra/grafana",
  ".github/workflows",
];
const files = [
  "pnpm-workspace.yaml",
  "turbo.json",
  "infra/docker-compose.yml",
  "render.yaml",
  ".env.example",
];

const missing = [];
for (const d of dirs) {
  const p = join(root, d);
  if (!existsSync(p) || !statSync(p).isDirectory()) missing.push(`${d}/`);
}
for (const f of files) {
  if (!existsSync(join(root, f))) missing.push(f);
}
// Every workspace app/package must be a real package.
for (const d of dirs.filter((d) => /^(apps|packages)\/[^/]+$/.test(d))) {
  if (!existsSync(join(root, d, "package.json"))) missing.push(`${d}/package.json`);
}

if (missing.length) {
  console.error("Repository structure does not match SRS §6. Missing:");
  for (const m of missing) console.error(`  - ${m}`);
  process.exit(1);
}
console.log(`Repository structure matches SRS §6 (${dirs.length} directories, ${files.length} files checked).`);
