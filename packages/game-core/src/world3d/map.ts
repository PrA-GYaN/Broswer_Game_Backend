/**
 * The 3D map, as plain data for the server, the bots and the renderer. Everything solid is
 * a box along the axes or a ramp, which is a box with its top cut off at an angle.
 *
 * Nobody can leave through the outer walls, but in the west and the east there is a gap in
 * them: who walks through falls out of the map.
 */
import type { Vec3 } from "./types.js";

export interface MapBox {
  /** What it is, for drawing it. They all stop players and bullets the same way. */
  readonly kind: "floor" | "wall" | "crate" | "platform";
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface MapRamp {
  readonly kind: "ramp";
  readonly min: Vec3;
  readonly max: Vec3;
  /** The direction in which it goes up, from min.y to max.y. At most 45°, or players could not stand on it. */
  readonly rises: "+x" | "-x" | "+z" | "-z";
}

export type MapSolid = MapBox | MapRamp;

export interface Map3d {
  /** Stored with every match, so never reuse it for another layout. */
  readonly id: string;
  /** The floor reaches from 0 to these. */
  readonly width: number;
  readonly depth: number;
  /** A player whose feet are below this has fallen out of the map. */
  readonly killY: number;
  readonly solids: readonly MapSolid[];
  /** One for each player, with the direction they look in. */
  readonly spawns: ReadonlyArray<Vec3 & { readonly yaw: number }>;
}

const WIDTH = 1600;
const DEPTH = 1200;

type Range = readonly [from: number, to: number];
const box = (kind: MapBox["kind"], x: Range, y: Range, z: Range): MapBox => ({ kind, min: { x: x[0], y: y[0], z: z[0] }, max: { x: x[1], y: y[1], z: z[1] } });
const ramp = (rises: MapRamp["rises"], x: Range, y: Range, z: Range): MapRamp => ({ ...box("platform", x, y, z), kind: "ramp", rises });

const OPPOSITE = { "+x": "-x", "-x": "+x", "+z": "-z", "-z": "+z" } as const;
/** The same thing on the other side of the centre, so that no side of the map is better. */
function opposite(solid: MapSolid): MapSolid {
  const turned = {
    min: { x: WIDTH - solid.max.x, y: solid.min.y, z: DEPTH - solid.max.z },
    max: { x: WIDTH - solid.min.x, y: solid.max.y, z: DEPTH - solid.min.z },
  };
  return solid.kind === "ramp" ? { ...solid, ...turned, rises: OPPOSITE[solid.rises] } : { ...solid, ...turned };
}

const HALF: readonly MapSolid[] = [
  // Outer walls, with the gap from z = 500 to 700.
  box("wall", [-40, WIDTH + 40], [-40, 200], [-40, 0]),
  box("wall", [-40, 0], [-40, 200], [0, 500]),
  box("wall", [-40, 0], [-40, 200], [700, DEPTH]),
  // The way up to the bridge in the centre, and two of the pillars below it.
  ramp("+x", [410, 650], [0, 120], [540, 660]),
  box("wall", [650, 690], [0, 100], [450, 490]),
  box("wall", [650, 690], [0, 100], [710, 750]),
  // The high ground in the corner with its ramp, and a second block that takes a jump to reach.
  box("platform", [160, 460], [0, 100], [140, 300]),
  ramp("-z", [160, 260], [0, 100], [300, 500]),
  box("platform", [540, 760], [0, 100], [160, 280]),
  // Cover on the ground.
  box("wall", [1000, 1040], [0, 150], [100, 340]),
  box("wall", [1200, 1480], [0, 150], [320, 360]),
  box("crate", [800, 850], [0, 50], [340, 390]),
  box("crate", [300, 350], [0, 50], [600, 650]),
  // Two steps: the second crate is only reachable from the first.
  box("crate", [1300, 1350], [0, 50], [150, 200]),
  box("crate", [1350, 1400], [0, 100], [150, 200]),
];

const SPAWNS = [
  { x: 80, z: 80 },
  { x: 560, z: 80 },
  { x: 1120, z: 80 },
  { x: 1520, z: 80 },
];

export const ARENA_3D: Map3d = {
  id: "arena-3d-01",
  width: WIDTH,
  depth: DEPTH,
  killY: -400,
  solids: [
    box("floor", [0, WIDTH], [-40, 0], [0, DEPTH]),
    // The bridge: players fit below it, but hit their heads when they jump there.
    box("platform", [650, 950], [100, 120], [450, 750]),
    ...HALF,
    ...HALF.map(opposite),
  ],
  // Next to each other in this list, two players start on opposite sides.
  spawns: SPAWNS.flatMap(({ x, z }) => [
    { x, y: 0, z, yaw: Math.PI / 2 },
    { x: WIDTH - x, y: 0, z: DEPTH - z, yaw: -Math.PI / 2 },
  ]),
};
