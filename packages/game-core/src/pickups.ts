/** Pickups (Sprint 4, ADR-011): where they appear, who gets them and what they do. */
import { gunOf } from "./combat.js";
import { ARENA_MAP, HEALTH_PICKUP_HP, MAX_HP, PICKUP_RADIUS, PLAYER_RADIUS } from "./constants.js";
import { nextRandom, type RngState } from "./rng.js";
import type { Pickup, PickupKind, PlayerState, Zone } from "./types.js";

/**
 * A random place for a pickup: anywhere that puts all of it inside both the arena
 * and the zone. Points are drawn from the rectangle around that area until one
 * fits. More than 3 in 4 do, so it takes one or two tries.
 */
export function randomPickupPlace(rng: RngState, zone: Zone): [place: { x: number; y: number }, next: RngState] {
  const reach = zone.radius - PICKUP_RADIUS;
  const left = Math.max(PICKUP_RADIUS, zone.x - reach);
  const right = Math.min(ARENA_MAP.width - PICKUP_RADIUS, zone.x + reach);
  const top = Math.max(PICKUP_RADIUS, zone.y - reach);
  const bottom = Math.min(ARENA_MAP.height - PICKUP_RADIUS, zone.y + reach);
  for (let next = rng; ; ) {
    const [rx, afterX] = nextRandom(next);
    const [ry, afterY] = nextRandom(afterX);
    next = afterY;
    const x = left + rx * (right - left);
    const y = top + ry * (bottom - top);
    if ((x - zone.x) ** 2 + (y - zone.y) ** 2 <= reach * reach) return [{ x, y }, next];
  }
}

/**
 * The living player who gets a pickup: the nearest of those touching it, so the
 * order of the players only matters between two at exactly the same distance.
 */
export function collectorOf(pickup: Pickup, players: readonly PlayerState[]): PlayerState | undefined {
  let nearest: PlayerState | undefined;
  let nearestDistance = (PLAYER_RADIUS + PICKUP_RADIUS) ** 2;
  for (const player of players) {
    if (!player.alive) continue;
    const distance = (player.x - pickup.x) ** 2 + (player.y - pickup.y) ** 2;
    if (nearest ? distance < nearestDistance : distance <= nearestDistance) {
      nearest = player;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** What a pickup does to its collector at `tick`. It is used up even if they had no need for it. A cooldown reset fills a gun's magazine too. */
export function applyPickup(player: PlayerState, kind: PickupKind, tick: number): PlayerState {
  if (kind === "health") return { ...player, hp: Math.min(MAX_HP, player.hp + HEALTH_PICKUP_HP) };
  return {
    ...player,
    fireReadyAt: Math.min(player.fireReadyAt, tick),
    dashReadyAt: Math.min(player.dashReadyAt, tick),
    shieldReadyAt: Math.min(player.shieldReadyAt, tick),
    ammo: gunOf(player)?.magazine ?? 0,
    reloadUntil: 0,
  };
}
