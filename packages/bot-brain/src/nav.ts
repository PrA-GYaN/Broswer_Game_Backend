/**
 * How bots find their way through the 3D map (BOT-10, S8-T10).
 *
 * The places are found by walking: from the spawn points, a body goes to the neighbouring
 * points of a grid by the rules of game-core, and by jumping if walking doesn't do. Where
 * it gets, a bot gets too, so there is no second description of the map to keep in step.
 */
import { ACTION_JUMP, PLAYER_SPEED, moveBody, spawnBody, trace, type Body, type PlayerInput3d, type Vec3, type World3d } from "@pragyan0000/arena-game-core";

const CELL = 40;
/** A way to a neighbour that takes longer than this is none. */
const MAX_STEP_TICKS = 30;
/** What a jump costs on top of its ticks, so that bots don't hop without a need. */
const JUMP_COST = 6;
/** Two arrivals this close in height are the same place. */
const SAME_HEIGHT = 8;
/** Higher than a crate. */
const RAISED = 90;
/** Longer than any list of links: at most a few for each of the 8 neighbours. */
const NO_LINK = 255;
const NEIGHBOURS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;
/** Somebody who runs along a wall any closer than this catches on it. */
const CLEARANCE = 1 / 16;
/** Of a cell, seen from its middle. */
const CORNERS = [[CELL / 2, CELL / 2], [-CELL / 2, CELL / 2], [-CELL / 2, -CELL / 2], [CELL / 2, -CELL / 2]] as const;

export interface Link {
  readonly to: number;
  readonly jump: boolean;
  readonly cost: number;
}

/** Every link into place `p` is at `start[p]` up to `start[p + 1]`: where it comes from, its number there, and its cost. */
interface Incoming {
  readonly start: Int32Array;
  readonly from: Int32Array;
  readonly index: Uint8Array;
  readonly cost: Uint8Array;
}

const UNREACHED = 0x7fffffff;

/** What a NavMap has worked out about its map, to be kept as JSON. */
export interface NavData {
  /** x, y and z of each place, one after the other. */
  readonly places: readonly number[];
  /** For each place `to`, `jump` (0 or 1) and `cost` of each link, one after the other. */
  readonly links: ReadonlyArray<readonly number[]>;
}

/** Everywhere a bot can stand, and how to get from place to place. */
export class NavMap {
  readonly places: Vec3[] = [];
  readonly links: Link[][] = [];
  /** The middle of the map, where the zone closes in. */
  readonly centre: { readonly x: number; readonly z: number };
  /** The places from which a bot looks over crates and low walls. */
  readonly raised: number[] = [];
  readonly #columns: number;
  readonly #rows: number;
  /** The places above each other in one cell of the grid. */
  readonly #cells = new Map<number, number[]>();
  /**
   * By destination: which of its links to take from every place, or NO_LINK. Only a memory of
   * what routesTo has worked out. One byte each, as a large map has thousands of places.
   */
  readonly #routes = new Map<number, Uint8Array>();
  /** By place: whether there is ground under its whole cell. Only a memory of what isFirm has found. */
  readonly #firm: Array<boolean | undefined> = [];

  /** Works out the ways of the map, unless `known` has them from an earlier `data()` for the same map and rules. */
  constructor(world: World3d, known?: NavData) {
    this.centre = { x: world.map.width / 2, z: world.map.depth / 2 };
    this.#columns = Math.floor(world.map.width / CELL);
    this.#rows = Math.floor(world.map.depth / CELL);
    if (known) this.#restore(known);
    else this.#explore(world);
    this.places.forEach(({ y }, i) => y > RAISED && this.raised.push(i));
  }

  #explore(world: World3d): void {
    const bodies: Body[] = [];
    const placeOf = (cell: number, body: Body): number => {
      const here = this.#cells.get(cell) ?? [];
      const known = here.find((i) => Math.abs(this.places[i]!.y - body.y) < SAME_HEIGHT);
      if (known !== undefined) return known;
      const place = this.places.push({ x: body.x, y: body.y, z: body.z }) - 1;
      bodies.push(body);
      this.links.push([]);
      this.#cells.set(cell, [...here, place]);
      return place;
    };

    for (let i = 0; i < world.map.spawns.length; i++) {
      const spawn = spawnBody(world, "nav", i);
      const cell = this.#cellAt(spawn.x, spawn.z);
      const arrived = walk(world, spawn, this.#centreOf(cell), false);
      if (arrived) placeOf(cell, arrived.body);
    }
    // `places` grows while this goes through it.
    for (let from = 0; from < this.places.length; from++) {
      const body = bodies[from]!;
      const [column, row] = [Math.floor(body.x / CELL), Math.floor(body.z / CELL)];
      for (const [dx, dz] of NEIGHBOURS) {
        if (column + dx < 0 || column + dx >= this.#columns || row + dz < 0 || row + dz >= this.#rows) continue;
        const cell = column + dx + (row + dz) * this.#columns;
        const goal = this.#centreOf(cell);
        const walked = walk(world, body, goal, false);
        // A jump is for what walking can't reach: something higher, or the other side of a gap.
        const jumped = walked && walked.body.y > body.y - SAME_HEIGHT ? undefined : walk(world, body, goal, true);
        for (const [way, jump] of [[walked, false], [jumped, true]] as const) {
          if (!way) continue;
          const to = placeOf(cell, way.body);
          if (!this.links[from]!.some((link) => link.to === to)) this.links[from]!.push({ to, jump, cost: way.ticks + (jump ? JUMP_COST : 0) });
        }
      }
    }
  }

  data(): NavData {
    return { places: this.places.flatMap(({ x, y, z }) => [x, y, z]), links: this.links.map((links) => links.flatMap(({ to, jump, cost }) => [to, jump ? 1 : 0, cost])) };
  }

  #restore({ places, links }: NavData): void {
    for (let i = 0; i < places.length; i += 3) {
      const [x, y, z] = [places[i]!, places[i + 1]!, places[i + 2]!];
      const cell = this.#cellAt(x, z);
      this.#cells.set(cell, [...(this.#cells.get(cell) ?? []), this.places.push({ x, y, z }) - 1]);
    }
    for (const flat of links) this.links.push(Array.from({ length: flat.length / 3 }, (_, i) => ({ to: flat[3 * i]!, jump: flat[3 * i + 1] === 1, cost: flat[3 * i + 2]! })));
  }

  /** The place somebody at `at` is at, or nearest to. */
  placeAt(at: Vec3): number {
    const cell = this.#cellAt(at.x, at.z);
    let nearest = this.#nearestOf(this.#cells.get(cell) ?? [], at);
    // Beside a wall the middle of the own cell may be inside it. A place far above or below is not where they are.
    if (nearest === undefined || Math.abs(this.places[nearest]!.y - at.y) > 2 * CELL) {
      const [column, row] = [cell % this.#columns, Math.floor(cell / this.#columns)];
      const around = NEIGHBOURS.flatMap(([dx, dz]) => (column + dx < 0 || column + dx >= this.#columns ? [] : (this.#cells.get(column + dx + (row + dz) * this.#columns) ?? [])));
      nearest = this.#nearestOf(nearest === undefined ? around : [nearest, ...around], at);
    }
    return nearest ?? this.#nearestOf(this.places.keys(), at)!;
  }

  /** Whether somebody can run straight from one point to another on the same level: with nothing in the way, and ground under them all along. */
  isStraight(world: World3d, from: Vec3, to: Vec3): boolean {
    if (Math.abs(to.y - from.y) > 1) return false;
    const path = { x: to.x - from.x, y: 0, z: to.z - from.z };
    const steps = Math.ceil(Math.sqrt(path.x ** 2 + path.z ** 2) / (CELL / 4));
    for (let i = 1; i < steps; i++) {
      const cell = this.#cells.get(this.#cellAt(from.x + (path.x * i) / steps, from.z + (path.z * i) / steps));
      if (!cell?.some((place) => Math.abs(this.places[place]!.y - from.y) <= 1 && this.#isFirm(world, place))) return false;
    }
    return trace(world.forBodies, { x: from.x, y: Math.max(from.y, to.y), z: from.z }, path, CLEARANCE) === null;
  }

  /** At the edge of a platform somebody can stand in the middle of a cell, and fall next to it. */
  #isFirm(world: World3d, place: number): boolean {
    return (this.#firm[place] ??= CORNERS.every(([dx, dz]) => {
      const { x, y, z } = this.places[place]!;
      return trace(world.forPoints, { x: x + dx, y: y + 1, z: z + dz }, { x: 0, y: -2, z: 0 }, 0) !== null;
    }));
  }

  /** The first link of the best way from one place to another. Undefined if it is the same place. */
  next(from: number, to: number): Link | undefined {
    let routes = this.#routes.get(to);
    if (!routes) this.#routes.set(to, (routes = this.#routesTo(to)));
    return this.links[from]![routes[from]!];
  }

  /** Dijkstra's algorithm backwards from the destination. Costs are small whole numbers, so a list per cost will do. */
  #routesTo(to: number): Uint8Array {
    const { start, from, index, cost } = this.#incoming;
    const best = new Int32Array(this.places.length).fill(UNREACHED);
    const routes = new Uint8Array(this.places.length).fill(NO_LINK);
    best[to] = 0;
    const byCost: Array<number[] | undefined> = [[to]];
    for (let sum = 0; sum < byCost.length; sum++) {
      const places = byCost[sum];
      if (!places) continue;
      for (const place of places) {
        if (best[place] !== sum) continue;
        for (let i = start[place]!; i < start[place + 1]!; i++) {
          const total = sum + cost[i]!;
          const before = from[i]!;
          if (total >= best[before]!) continue;
          best[before] = total;
          routes[before] = index[i]!;
          // No gaps: an array with holes is slow.
          while (byCost.length <= total) byCost.push(undefined);
          (byCost[total] ??= []).push(before);
        }
      }
      byCost[sum] = undefined;
    }
    return routes;
  }

  #reversed: Incoming | undefined;
  /** The links by where they lead, in the order of the places they come from. */
  get #incoming(): Incoming {
    if (this.#reversed) return this.#reversed;
    const start = new Int32Array(this.places.length + 1);
    for (const links of this.links) for (const { to } of links) start[to + 1]!++;
    for (let i = 0; i < this.places.length; i++) start[i + 1]! += start[i]!;
    const count = start[this.places.length]!;
    const incoming = { start, from: new Int32Array(count), index: new Uint8Array(count), cost: new Uint8Array(count) };
    const next = start.slice();
    this.links.forEach((links, from) =>
      links.forEach((link, index) => {
        const i = next[link.to]!++;
        incoming.from[i] = from;
        incoming.index[i] = index;
        incoming.cost[i] = link.cost;
      }),
    );
    return (this.#reversed = incoming);
  }

  #nearestOf(places: Iterable<number>, { x, y, z }: Vec3): number | undefined {
    let nearest: number | undefined;
    let nearestDistance = Infinity;
    for (const i of places) {
      const p = this.places[i]!;
      // Height counts more: the bridge is not the ground below it.
      const distance = (p.x - x) ** 2 + (p.z - z) ** 2 + 4 * (p.y - y) ** 2;
      if (distance < nearestDistance) [nearest, nearestDistance] = [i, distance];
    }
    return nearest;
  }

  #cellAt(x: number, z: number): number {
    const index = (value: number, count: number) => Math.min(count - 1, Math.max(0, Math.floor(value / CELL)));
    return index(x, this.#columns) + index(z, this.#rows) * this.#columns;
  }

  #centreOf(cell: number): { x: number; z: number } {
    return { x: ((cell % this.#columns) + 0.5) * CELL, z: (Math.floor(cell / this.#columns) + 0.5) * CELL };
  }
}

/** Goes straight to a point on the ground plan. Undefined if the body doesn't end up standing there. */
function walk(world: World3d, start: Body, goal: { readonly x: number; readonly z: number }, jump: boolean): { readonly body: Body; readonly ticks: number } | undefined {
  let body = start;
  for (let ticks = 0; ticks <= MAX_STEP_TICKS; ticks++) {
    if (body.grounded && Math.abs(body.x - goal.x) < 0.5 && Math.abs(body.z - goal.z) < 0.5) return { body, ticks };
    const input: PlayerInput3d = { move: steerTo(body, goal), yaw: 0, pitch: 0, actions: jump && ticks === 0 ? ACTION_JUMP : 0 };
    const next = moveBody(world, body, input);
    // Stuck at a wall.
    if (next.grounded && body.grounded && Math.abs(next.x - body.x) + Math.abs(next.z - body.z) < 0.5) return undefined;
    body = next;
  }
  return undefined;
}

/** Full speed towards a point, and just as far as it is for the last step. */
export function steerTo(from: { readonly x: number; readonly z: number }, to: { readonly x: number; readonly z: number }): { x: number; z: number } {
  const [dx, dz] = [to.x - from.x, to.z - from.z];
  const distance = Math.sqrt(dx * dx + dz * dz);
  if (distance < 1e-6) return { x: 0, z: 0 };
  const speed = Math.min(1, distance / PLAYER_SPEED);
  return { x: (dx / distance) * speed, z: (dz / distance) * speed };
}
