/** The safe zone (Sprint 4, ADR-011). It depends on the match's time alone. */
import { ARENA_MAP, ZONE_RADII, ZONE_SHRINK_INTERVAL_TICKS } from "./constants.js";
import type { Zone } from "./types.js";

/** The zone after `elapsed` ticks of the match. It shrinks in steps: nothing changes between two shrinks. */
export function zoneAt(elapsed: number): Zone {
  const stage = Math.min(Math.floor(elapsed / ZONE_SHRINK_INTERVAL_TICKS), ZONE_RADII.length - 1);
  return { x: ARENA_MAP.width / 2, y: ARENA_MAP.height / 2, radius: ZONE_RADII[stage]! };
}

/** The next shrink after `elapsed` ticks: when it comes and the radius it leaves. Null after the last one. */
export function nextZoneShrink(elapsed: number): { readonly elapsed: number; readonly radius: number } | null {
  const stage = Math.floor(elapsed / ZONE_SHRINK_INTERVAL_TICKS) + 1;
  const radius = ZONE_RADII[stage];
  return radius === undefined ? null : { elapsed: stage * ZONE_SHRINK_INTERVAL_TICKS, radius };
}

/** A player is outside once their centre is. On the edge is still inside. */
export function isOutsideZone(zone: Zone, { x, y }: { readonly x: number; readonly y: number }): boolean {
  const dx = x - zone.x;
  const dy = y - zone.y;
  return dx * dx + dy * dy > zone.radius * zone.radius;
}
