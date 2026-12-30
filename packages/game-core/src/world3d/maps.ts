/** Every map of the 3D mode (W3D-08). The server picks one and sends its id. */
import { CITADEL } from "./citadel.js";
import { ARENA_3D, type Map3d } from "./map.js";

export const MAPS_3D: readonly Map3d[] = [ARENA_3D, CITADEL];

export function map3dById(id: string): Map3d | undefined {
  return MAPS_3D.find((map) => map.id === id);
}
