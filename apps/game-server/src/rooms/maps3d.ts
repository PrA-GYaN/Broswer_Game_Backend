/**
 * The maps of the 3D mode, ready to play on (S10-T03, S10-T04): the solids sorted for tracing,
 * and the bots' knowledge of the ways.
 *
 * Working out the ways of Citadel takes about 0.6 s on a whole CPU core, and 10 to 12 s on the
 * tenth of one that the free plan gives. So `pnpm build` does it (prepareNav.ts) and leaves
 * them in dist/nav. Without those files, as in tests and in `pnpm dev`, it is done here.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { NavMap, type NavData } from "@arena/bot-brain";
import { MAPS_3D, createWorld3d, type Map3d, type World3d } from "@pragyan0000/arena-game-core";

export interface Playable {
  readonly world: World3d;
  readonly nav: NavMap;
}

const NAV_DIR = new URL("../nav/", import.meta.url);
const fileOf = (map: Map3d, dir: URL) => new URL(`${map.id}.json`, dir);
const ready = new Map<string, Playable>();

/** Every room on a map shares one of these. */
export function playable(map: Map3d): Playable {
  let ground = ready.get(map.id);
  if (!ground) {
    const world = createWorld3d(map);
    ready.set(map.id, (ground = { world, nav: new NavMap(world, savedWays(map)) }));
  }
  return ground;
}

/** All maps, before the first match rather than in the middle of one. */
export function prepareMaps(): void {
  for (const map of MAPS_3D) playable(map);
}

export function savedWays(map: Map3d, dir = NAV_DIR): NavData | undefined {
  const file = fileOf(map, dir);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as NavData) : undefined;
}

/** For the build: always worked out again, so that they fit the map and the rules of this build. */
export function saveWays(dir = NAV_DIR): void {
  mkdirSync(dir, { recursive: true });
  for (const map of MAPS_3D) writeFileSync(fileOf(map, dir), JSON.stringify(new NavMap(createWorld3d(map)).data()));
}
