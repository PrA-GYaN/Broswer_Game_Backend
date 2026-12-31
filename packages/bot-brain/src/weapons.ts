/** How a bot uses each weapon (BOT-09, S7-T09). What the weapons can do is in game-core's GUNS. */
import { GUNS, LASER_RANGE, bulletDistance, type GunId, type WeaponId } from "@pragyan0000/arena-game-core";

/** Distances in units to the target. */
export interface Tactics {
  /** It shoots up to this far. */
  readonly fire: number;
  /** It closes in on a target down to `approach`, and backs off below `retreat`. */
  readonly approach: number;
  readonly retreat: number;
  /** Its aiming error is this many times as large with this weapon. Chosen so that every weapon wins about as often (`pnpm balance`). */
  readonly care: number;
}

export const TACTICS: Readonly<Record<WeaponId, Tactics>> = {
  laser: { fire: LASER_RANGE, approach: 0.75 * LASER_RANGE, retreat: 0.4 * LASER_RANGE, care: 1.3 },
  pistol: { fire: 0.9 * GUNS.pistol.range, approach: 0.65 * GUNS.pistol.range, retreat: 0.4 * GUNS.pistol.range, care: 1 },
  smg: { fire: 0.95 * GUNS.smg.range, approach: 0.6 * GUNS.smg.range, retreat: 0.3 * GUNS.smg.range, care: 0.55 },
  // Every step closer means more pellets on the target.
  shotgun: { fire: 0.8 * GUNS.shotgun.range, approach: 0.4 * GUNS.shotgun.range, retreat: 0, care: 1 },
  // Out of everyone else's range, and never where its own damage is low.
  sniper: { fire: 0.8 * GUNS.sniper.range, approach: 0.6 * GUNS.sniper.range, retreat: 1.4 * GUNS.sniper.closeRange, care: 2 },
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

export interface Tactics3d extends Tactics {
  /** From this far on it stands still for a shot. */
  readonly steadyBeyond: number;
  /** Where it stands still it fires this many shots before it runs on. */
  readonly shotsPerStop: readonly [least: number, most: number];
  /** It looks for a raised spot when it sees nobody. */
  readonly climbs: boolean;
}

/** In the 3D mode a shot reaches across the map, so these are the distances at which each gun is at its best. */
export const TACTICS_3D: Readonly<Record<GunId, Tactics3d>> = {
  pistol: { fire: 1800, approach: 900, retreat: 200, steadyBeyond: 200, care: 0.75, shotsPerStop: [3, 5], climbs: false },
  smg: { fire: 1200, approach: 450, retreat: 100, steadyBeyond: 400, care: 0.9, shotsPerStop: [5, 9], climbs: false },
  // Every step closer means more pellets on the target, and the damage falls after 10 m.
  shotgun: { fire: 500, approach: 200, retreat: 0, steadyBeyond: Infinity, care: 1, shotsPerStop: [1, 1], climbs: false },
  // Away from the guns that are stronger up close.
  sniper: { fire: 3000, approach: 1400, retreat: 500, steadyBeyond: 0, care: 0.45, shotsPerStop: [1, 1], climbs: true },
};
