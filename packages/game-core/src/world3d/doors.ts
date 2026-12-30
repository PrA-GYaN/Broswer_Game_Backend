/**
 * Doors (S10-T05, W3D-10). A door is open or closed, and changes at once: clients draw the
 * movement. Closed, it is a solid of metal. Everybody can use the switches beside it.
 */
import type { PlayerId } from "../types.js";
import { DOOR_COOLDOWN_TICKS, PLAYER_HEIGHT, PLAYER_RADIUS, USE_REACH } from "./constants.js";
import { BODY_MARGIN, type World3d } from "./trace.js";
import type { Vec3 } from "./types.js";

export interface DoorState {
  readonly open: boolean;
  /** The tick of the last change, or 0. */
  readonly changedAt: number;
}

type Person = Vec3 & { readonly id: PlayerId; readonly alive: boolean };

/** All doors of a map as a match starts: open. */
export function openDoors({ map }: World3d): DoorState[] {
  return map.doors.map(() => ({ open: true, changedAt: 0 }));
}

/** The door whose switch is the nearest within reach, as its place in the map's list. Undefined if there is none. */
export function doorInReach({ map }: World3d, { x, y, z }: Vec3): number | undefined {
  let nearest: number | undefined;
  let nearestDistance = USE_REACH * USE_REACH;
  map.doors.forEach(({ switches }, i) => {
    for (const s of switches) {
      const distance = (s.x - x) ** 2 + (s.y - (y + PLAYER_HEIGHT / 2)) ** 2 + (s.z - z) ** 2;
      if (distance <= nearestDistance) [nearest, nearestDistance] = [i, distance];
    }
  });
  return nearest;
}

/**
 * What the doors are after a player has used the switch they stand at, or null if that does
 * nothing: no switch in reach, a door that has just moved, or one that would close on somebody.
 */
export function useDoor(world: World3d, doors: readonly DoorState[], user: Person, players: readonly Person[], tick: number): readonly DoorState[] | null {
  const i = doorInReach(world, user);
  if (i === undefined) return null;
  const now = doors.length > 0 ? doors : openDoors(world);
  const { open, changedAt } = now[i]!;
  if (changedAt > 0 && tick < changedAt + DOOR_COOLDOWN_TICKS) return null;
  const { min, max } = world.map.doors[i]!;
  const r = PLAYER_RADIUS + BODY_MARGIN;
  const inTheWay = (p: Person) => p.alive && p.x > min.x - r && p.x < max.x + r && p.z > min.z - r && p.z < max.z + r && p.y < max.y + BODY_MARGIN && p.y + PLAYER_HEIGHT > min.y;
  if (open && players.some(inTheWay)) return null;
  return now.map((door, k) => (k === i ? { open: !open, changedAt: tick } : door));
}
