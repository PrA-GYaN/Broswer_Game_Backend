/** How a bot uses each weapon (BOT-09, S7-T09). What the weapons can do is in game-core's GUNS. */
import { BULLET_GRAVITY, GUNS, GUNS_3D, LASER_RANGE, bulletDistance, type GunId, type WeaponId } from "@pragyan0000/arena-game-core";

/** Distances in units to the target. */
export interface Tactics {
  /** It shoots up to this far. */
  readonly fire: number;
  /** It closes in on a target down to `approach`, and backs off below `retreat`. */
  readonly approach: number;
  readonly retreat: number;
}

export const TACTICS: Readonly<Record<WeaponId, Tactics>> = {
  laser: { fire: LASER_RANGE, approach: 0.75 * LASER_RANGE, retreat: 0.4 * LASER_RANGE },
  pistol: { fire: 0.9 * GUNS.pistol.range, approach: 0.65 * GUNS.pistol.range, retreat: 0.4 * GUNS.pistol.range },
  smg: { fire: 0.95 * GUNS.smg.range, approach: 0.6 * GUNS.smg.range, retreat: 0.3 * GUNS.smg.range },
  // Every step closer means more pellets on the target.
  shotgun: { fire: 0.8 * GUNS.shotgun.range, approach: 0.4 * GUNS.shotgun.range, retreat: 0 },
  // Out of everyone else's range, and never where its own damage is low.
  sniper: { fire: 0.8 * GUNS.sniper.range, approach: 0.6 * GUNS.sniper.range, retreat: 1.4 * GUNS.sniper.closeRange },
};

/** Ticks of flight until a bullet has gone each distance. It is asked for every bot in every tick, so it is worked out once. */
function flightOf(gun: GunId): readonly number[] {
  const reached: number[] = [];
  while ((reached.at(-1) ?? 0) < GUNS[gun].range) reached.push(bulletDistance(GUNS[gun], reached.length + 1));
  return reached;
}
const FLIGHT: Readonly<Record<GunId, readonly number[]>> = { pistol: flightOf("pistol"), smg: flightOf("smg"), shotgun: flightOf("shotgun"), sniper: flightOf("sniper") };

/** Ticks a bullet needs for this distance. 0 for the laser. */
export function flightTicks(weapon: WeaponId, distance: number): number {
  if (weapon === "laser") return 0;
  const ticks = FLIGHT[weapon].findIndex((reached) => reached >= distance);
  return ticks < 0 ? FLIGHT[weapon].length : ticks + 1;
}

/** The same guns in the 3D mode, where the sniper reaches further. */
export const TACTICS_3D: Readonly<Record<GunId, Tactics>> = {
  pistol: TACTICS.pistol,
  smg: TACTICS.smg,
  shotgun: TACTICS.shotgun,
  sniper: { fire: 0.8 * GUNS_3D.sniper.range, approach: 0.6 * GUNS_3D.sniper.range, retreat: 1.4 * GUNS_3D.sniper.closeRange },
};

interface Flight {
  readonly ticks: number;
  /** How far gravity has pulled the bullet down by then. */
  readonly drop: number;
}

/** How far a bullet of the 3D mode has got after each tick, and how far it has fallen. */
function flightsOf3d(gun: GunId): ReadonlyArray<Flight & { readonly reached: number }> {
  const { speed, drag, range } = GUNS_3D[gun];
  const flights = [{ ticks: 0, reached: 0, drop: 0 }];
  let [forward, down] = [speed, 0];
  for (let last = flights[0]!; last.reached < range; last = flights.at(-1)!) {
    flights.push({ ticks: last.ticks + 1, reached: last.reached + forward, drop: last.drop + down });
    forward *= 1 - drag;
    down = down * (1 - drag) + BULLET_GRAVITY;
  }
  return flights;
}
const FLIGHT_3D = { pistol: flightsOf3d("pistol"), smg: flightsOf3d("smg"), shotgun: flightsOf3d("shotgun"), sniper: flightsOf3d("sniper") };

/** The flight over this distance, or as far as the gun reaches. Parts of a tick count. */
export function flightOf3d(gun: GunId, distance: number): Flight {
  const flights = FLIGHT_3D[gun];
  const i = flights.findIndex(({ reached }) => reached >= distance);
  if (i <= 0) return flights.at(i)!;
  const [a, b] = [flights[i - 1]!, flights[i]!];
  const part = (distance - a.reached) / (b.reached - a.reached);
  return { ticks: a.ticks + part, drop: a.drop + part * (b.drop - a.drop) };
}
