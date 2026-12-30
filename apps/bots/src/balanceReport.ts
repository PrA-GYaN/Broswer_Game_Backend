/**
 * `pnpm balance --mode fps --map citadel-01 --matches 1000 --players 6 --difficulty normal --seed 1`:
 * wins per weapon of a mode (ffa: Classic, fps: 3D), and in 3D per spawn point, in matches
 * between bots. Without --map, 3D is played on every map. Exits with 1 if a weapon or a spawn
 * point wins more than MAX_FAIR_SHARE times its fair share.
 */
import { parseArgs } from "node:util";
import { BOT_DIFFICULTIES, type BotDifficultyName } from "@arena/bot-brain";
import { MAPS_3D, map3dById, type Map3d } from "@pragyan0000/arena-game-core";
import { BALANCE_DEFAULTS, BALANCE_MODES, MAX_FAIR_SHARE, runBalance } from "./balance.js";

const text = (value: unknown) => ({ type: "string", default: String(value) }) as const;
const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { mode: text(BALANCE_DEFAULTS.mode), matches: text(BALANCE_DEFAULTS.matches), players: text(BALANCE_DEFAULTS.players), seed: text(BALANCE_DEFAULTS.seed), difficulty: text(BALANCE_DEFAULTS.difficulty), map: { type: "string" } },
});
const whole = (name: "matches" | "players" | "seed", min: number, max: number): number => {
  const value = Number(values[name]);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  return value;
};
if (!Object.hasOwn(BOT_DIFFICULTIES, values.difficulty)) throw new Error(`--difficulty must be one of ${Object.keys(BOT_DIFFICULTIES).join(", ")}`);
const mode = BALANCE_MODES.find((known) => known === values.mode);
if (!mode) throw new Error(`--mode must be one of ${BALANCE_MODES.join(", ")}`);

const picked = values.map === undefined ? undefined : map3dById(values.map);
if (values.map !== undefined && (mode !== "fps" || !picked)) throw new Error(`--map is for --mode fps, and must be one of ${MAPS_3D.map(({ id }) => id).join(", ")}`);
const maps: ReadonlyArray<Map3d | undefined> = mode === "ffa" ? [undefined] : picked ? [picked] : MAPS_3D;

for (const map of maps) {
  const started = performance.now();
  const report = runBalance({ mode, ...(map && { map }), matches: whole("matches", 1, 100_000), players: whole("players", 5, 8), seed: whole("seed", 0, 2 ** 31), difficulty: values.difficulty as BotDifficultyName });
  const { options } = report;
  console.log(`${options.matches} ${options.mode} matches${map ? ` on ${map.name}` : ""} of ${options.players} ${options.difficulty} bots, seeds ${options.seed} to ${options.seed + options.matches - 1}, in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  console.table(
    Object.fromEntries(
      report.weapons.map((w) => [
        w.weapon,
        {
          played: w.seats,
          wins: Number(w.wins.toFixed(1)),
          "win share": `${(100 * w.winShare).toFixed(1)} %`,
          "x fair share": Number(w.fairShare.toFixed(2)),
          "eliminations/match": Number(w.eliminationsPerMatch.toFixed(2)),
          "damage/match": Number(w.damagePerMatch.toFixed(0)),
          "shots/match": Number(w.shotsPerMatch.toFixed(1)),
          "hits/shot": Number(w.hitsPerShot.toFixed(2)),
          "reloads/match": Number(w.reloadsPerMatch.toFixed(1)),
        },
      ]),
    ),
  );
  if (report.spawns.length > 0) console.table(Object.fromEntries(report.spawns.map((s) => [`spawn ${s.spawn}`, { played: s.seats, wins: Number(s.wins.toFixed(1)), "x fair share": Number(s.fairShare.toFixed(2)) }])));
  console.log(`Refused actions: ${report.refused}. ${mode === "ffa" ? `Most bullets at once: ${report.peakBullets}. ` : ""}Mean length: ${report.meanSeconds.toFixed(0)} s.`);
  console.log(report.balanced ? `Balanced: no weapon or spawn point is above ${MAX_FAIR_SHARE} times its fair share.` : `Not balanced: the limit is ${MAX_FAIR_SHARE} times the fair share.`);
  if (!report.balanced) process.exitCode = 1;
}
