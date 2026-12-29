/** How a bot uses each weapon (BOT-09, S7-T09). What the weapons can do is in game-core's GUNS. */
import { GUNS, LASER_RANGE, bulletDistance, type GunId, type WeaponId } from "@pragyan0000/arena-game-core";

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
