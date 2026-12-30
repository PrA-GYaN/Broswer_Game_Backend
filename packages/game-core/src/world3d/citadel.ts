/**
 * Citadel (S10-T02, W3D-09): the large map, 60 by 48 m. An open court in the middle, a site in
 * the west and one in the east, passages from the court to both, a walk along the north
 * and the south, and a raised spot over the court and over each site.
 *
 * It is an original design (S10 AC11). Only this half is written down: the other one is
 * the same turned by 180° around the centre, so that no side is better.
 *
 *   north walk ------------------------------------------------
 *   |  gate |  granary   | |  barracks  | |   armoury    |     |
 *   |  foundry     | p |        court         | p |    chapel   |
 *   |     |   armoury    | |  barracks  | |   granary  | gate  |
 *   ------------------------------------------------ south walk
 */
import type { Map3d, MapArea, MapBox, MapDoor, MapRamp, MapSolid, Material } from "./map.js";
import type { Vec3 } from "./types.js";

const WIDTH = 3000;
const DEPTH = 2400;
/** Nobody gets on top of the buildings, or sees over them. */
const TALL = 260;

type Range = readonly [from: number, to: number];
const box = (kind: MapBox["kind"], x: Range, y: Range, z: Range, material?: Material): MapBox => ({
  kind,
  min: { x: x[0], y: y[0], z: z[0] },
  max: { x: x[1], y: y[1], z: z[1] },
  ...(material && { material }),
});
const ramp = (rises: MapRamp["rises"], x: Range, y: Range, z: Range): MapRamp => ({ ...box("platform", x, y, z), kind: "ramp", rises });
const building = (x: Range, z: Range): MapBox => box("wall", x, [0, TALL], z);
const area = (name: string, x: Range, z: Range): MapArea => ({ name, min: { x: x[0], z: z[0] }, max: { x: x[1], z: z[1] } });

const OPPOSITE = { "+x": "-x", "-x": "+x", "+z": "-z", "-z": "+z" } as const;
function turned(solid: MapSolid): MapSolid {
  const around = {
    min: { x: WIDTH - solid.max.x, y: solid.min.y, z: DEPTH - solid.max.z },
    max: { x: WIDTH - solid.min.x, y: solid.max.y, z: DEPTH - solid.min.z },
  };
  return solid.kind === "ramp" ? { ...solid, ...around, rises: OPPOSITE[solid.rises] } : { ...solid, ...around };
}
const bothSides = (places: readonly Vec3[]): Vec3[] => places.flatMap(({ x, y, z }) => [{ x, y, z }, { x: WIDTH - x, y, z: DEPTH - z }]);

const HALF: readonly MapSolid[] = [
  // Outer walls.
  building([-40, WIDTH + 40], [-40, 0]),
  building([-40, 0], [0, DEPTH]),

  // The buildings between the north walk and the rest, with two passages into the court.
  building([400, 1100], [300, 640]),
  building([1240, 1700], [300, 640]),
  building([1860, 2600], [300, 640]),
  // Cover on the north walk. Nobody sees from one end of it to the other.
  building([700, 740], [120, 300]),
  building([1440, 1480], [0, 160]),
  building([2200, 2240], [120, 300]),
  box("crate", [1000, 1050], [0, 50], [60, 110]),
  box("crate", [1900, 1950], [0, 50], [200, 250]),
  // The gates from the north and from the south walk into the west site.
  building([0, 220], [600, 640]),
  building([0, 220], [1760, 1800]),

  // The buildings between the west site and the court, with two passages.
  building([800, 1100], [640, 900]),
  building([800, 1100], [1040, 1400]),
  building([800, 1100], [1540, 1760]),

  // The west site: a raised spot with its ramp, a pillar, a container and crates to climb.
  box("platform", [0, 200], [0, 100], [1100, 1400]),
  ramp("+z", [0, 200], [0, 100], [900, 1100]),
  building([540, 600], [1200, 1260]),
  box("wall", [340, 580], [0, 100], [1480, 1560], "metal"),
  box("crate", [380, 440], [0, 50], [980, 1040]),
  box("crate", [440, 500], [0, 100], [980, 1040]),
  box("wall", [560, 572], [0, 120], [760, 880], "wood"),
  box("crate", [640, 690], [0, 50], [1600, 1650]),

  // The court: a raised spot at each side, low walls and crates.
  box("platform", [1100, 1220], [0, 100], [1080, 1360]),
  ramp("-x", [1220, 1380], [0, 100], [1160, 1280]),
  box("wall", [1320, 1480], [0, 60], [900, 930]),
  box("crate", [1240, 1290], [0, 50], [740, 790]),
  box("wall", [1640, 1652], [0, 120], [800, 920], "wood"),
];

/** In the passage from the court to the west site. A turned copy is in the one to the east site. */
const FOUNDRY_DOOR: MapDoor = {
  id: "foundry",
  min: { x: 880, y: 0, z: 900 },
  max: { x: 900, y: TALL, z: 1040 },
  switches: [
    { x: 845, y: 60, z: 905 },
    { x: 935, y: 60, z: 905 },
  ],
};
const CHAPEL_DOOR: MapDoor = {
  id: "chapel",
  min: { x: WIDTH - FOUNDRY_DOOR.max.x, y: 0, z: DEPTH - FOUNDRY_DOOR.max.z },
  max: { x: WIDTH - FOUNDRY_DOOR.min.x, y: TALL, z: DEPTH - FOUNDRY_DOOR.min.z },
  switches: FOUNDRY_DOOR.switches.map(({ x, y, z }) => ({ x: WIDTH - x, y, z: DEPTH - z })),
};

/** The first of these is next to the north-west corner, and the last behind the west site. */
const SPAWNS = [
  { x: 80, z: 60, yaw: Math.PI / 2 },
  { x: 1580, z: 250, yaw: Math.PI / 2 },
  { x: 2920, z: 60, yaw: Math.PI / 2 },
  { x: 60, z: 1620, yaw: -Math.PI / 2 },
];

export const CITADEL: Map3d = {
  id: "citadel-01",
  name: "Citadel",
  width: WIDTH,
  depth: DEPTH,
  killY: -400,
  solids: [
    box("floor", [0, WIDTH], [-40, 0], [0, DEPTH]),
    // The well in the middle of the court, the last cover when the zone closes.
    box("platform", [1450, 1550], [0, 50], [1150, 1250]),
    ...HALF,
    ...HALF.map(turned),
  ],
  doors: [FOUNDRY_DOOR, CHAPEL_DOOR],
  // Next to each other in this list, two players start on opposite sides.
  spawns: SPAWNS.flatMap(({ x, z, yaw }) => [
    { x, y: 0, z, yaw },
    { x: WIDTH - x, y: 0, z: DEPTH - z, yaw: -yaw },
  ]),
  zoneRadii: [1930, 1480, 1080, 720, 420, 200],
  pickupPlaces: bothSides([
    { x: 300, y: 0, z: 450 },
    { x: 100, y: 100, z: 1300 },
    { x: 460, y: 0, z: 1360 },
    { x: 950, y: 0, z: 970 },
    { x: 1160, y: 0, z: 460 },
    { x: 1780, y: 0, z: 460 },
    { x: 1160, y: 100, z: 1220 },
    { x: 2100, y: 0, z: 60 },
    { x: 1500, y: 0, z: 1060 },
    { x: 1420, y: 0, z: 1100 },
    { x: 1600, y: 0, z: 1120 },
  ]),
  areas: [
    area("North Walk", [0, WIDTH], [0, 300]),
    area("South Walk", [0, WIDTH], [2100, DEPTH]),
    area("Foundry Gate", [0, 400], [300, 640]),
    area("Foundry", [0, 800], [640, 1760]),
    area("Foundry Passage", [800, 1100], [640, 1220]),
    area("Foundry Arch", [800, 1100], [1220, 1760]),
    area("Court", [1100, 1900], [640, 1760]),
    area("Chapel Arch", [1900, 2200], [640, 1180]),
    area("Chapel Passage", [1900, 2200], [1180, 1760]),
    area("Chapel", [2200, WIDTH], [640, 1760]),
    area("Chapel Gate", [2600, WIDTH], [1760, 2100]),
    area("Chapel Yard", [2600, WIDTH], [300, 640]),
    area("Foundry Yard", [0, 400], [1760, 2100]),
    area("North Steps", [1100, 1900], [300, 640]),
    area("South Steps", [1100, 1900], [1760, 2100]),
  ],
};
