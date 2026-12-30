/**
 * How players move in 3D: running, jumping, falling, ramps, sliding along walls and
 * pushing each other. Pure functions; every change of position is traced through the map.
 */
import { COLLISION_ITERATIONS, PLAYER_SPEED } from "../constants.js";
import { ACTION_JUMP, GRAVITY, GROUND_SNAP, JUMP_SPEED, MAX_FALL_SPEED, MAX_PITCH, MAX_PUSH, PLAYER_HEIGHT, PLAYER_RADIUS } from "./constants.js";
import { BODY_MARGIN, dot, trace, type World3d } from "./trace.js";
import type { Body, PlayerInput3d, Vec3 } from "./types.js";

/** Directions one move can take: along a floor, a ramp, a wall, a second wall, and one to spare. */
const MAX_TURNS = 5;
const NOWHERE: Vec3 = { x: 0, y: 0, z: 0 };

/** A player standing at one of the map's spawn points. More players than points start over, and are then pushed apart. */
export function spawnBody(world: World3d, id: string, spawn: number): Body {
  const { spawns } = world.map;
  const { x, y, z, yaw } = spawns[spawn % spawns.length]!;
  return { id, x, y: y + BODY_MARGIN, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: true };
}

/**
 * Moves one player for one input. The speed along the ground is the same on ramps, in the
 * air and on the flat, and never above PLAYER_SPEED. A jump needs ground under the feet.
 * `pace` is the part of that speed they have, for somebody who is slowed down.
 */
export function moveBody(world: World3d, body: Body, input: PlayerInput3d, pace = 1): Body {
  let { y } = body;
  const move = cappedMove(input, pace);
  // Where the ground is, if they still stand on it: it may slope down, or have ended.
  const ground = body.grounded ? trace(world.forBodies, body, { x: 0, y: -GROUND_SNAP, z: 0 }, BODY_MARGIN) : null;
  if (ground) y -= GROUND_SNAP * ground.at;

  const jumps = ground !== null && (input.actions & ACTION_JUMP) !== 0;
  const walks = ground !== null && !jumps;
  const vy = (jumps ? JUMP_SPEED : body.vy) - GRAVITY;
  const fall = Math.max(-MAX_FALL_SPEED, vy);
  const path = walks ? along(ground.normal, move) : { ...move, y: fall };

  const { to, met } = slide(world, { x: body.x, y, z: body.z }, path, walks ? ground.normal : undefined);
  const grounded = walks || met.some((normal) => normal.y > 0);
  const bumped = fall > 0 && met.some((normal) => normal.y < 0);
  return { ...body, ...to, vx: to.x - body.x, vy: grounded || bumped ? 0 : fall, vz: to.z - body.z, grounded, ...aimOf(body, input) };
}

/** One tick for a player who asks for nothing: they stand still, or fall if there is no ground under them. */
export function restBody<B extends Body>(world: World3d, body: B): B {
  if (standsOnGround(world, body)) return { ...body, vx: 0, vy: 0, vz: 0 };
  return { ...body, ...moveBody(world, body, { move: { x: 0, z: 0 }, yaw: body.yaw, pitch: body.pitch, actions: 0 }) };
}

export function standsOnGround(world: World3d, body: Body): boolean {
  return body.grounded && trace(world.forBodies, body, { x: 0, y: -GROUND_SNAP, z: 0 }, BODY_MARGIN) !== null;
}

/**
 * Pushes overlapping players apart along the ground, half each. The map comes first: nobody
 * is pushed into a wall, so in a tight corner two players can overlap for a while. Pairs are
 * visited in the order of `bodies`, so the result is the same on every run.
 */
export function separateBodies<B extends Body>(world: World3d, bodies: readonly B[]): B[] {
  const moved = [...bodies];
  const push = (i: number, x: number, z: number) => {
    moved[i] = { ...moved[i]!, ...slide(world, moved[i]!, { x, y: 0, z }).to };
  };
  for (let pass = 0; pass < COLLISION_ITERATIONS; pass++) {
    for (let i = 0; i < moved.length; i++) {
      for (let j = i + 1; j < moved.length; j++) {
        const [a, b] = [moved[i]!, moved[j]!];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const squared = dx * dx + dz * dz;
        if (squared >= 4 * PLAYER_RADIUS * PLAYER_RADIUS || Math.abs(b.y - a.y) >= PLAYER_HEIGHT) continue;
        const distance = Math.sqrt(squared);
        const by = Math.min(MAX_PUSH, PLAYER_RADIUS - distance / 2);
        // On the same spot there is no direction to push along: split them along x.
        const x = distance === 0 ? by : (dx / distance) * by;
        const z = distance === 0 ? 0 : (dz / distance) * by;
        push(i, -x, -z);
        push(j, x, z);
      }
    }
  }
  return moved;
}

export function hasFallenOut(world: World3d, { y }: Vec3): boolean {
  return y < world.map.killY;
}

/**
 * Moves along `path` as far as the map allows, turning along everything in the way. `met`
 * has the normals of what that was. `ground` is what the player walks on, if they do.
 */
function slide(world: World3d, from: Vec3, path: Vec3, ground?: Vec3): { readonly to: Vec3; readonly met: readonly Vec3[] } {
  let to = from;
  let left = path;
  let floor = ground;
  const met: Vec3[] = [];
  for (let turn = 0; turn < MAX_TURNS && (left.x !== 0 || left.y !== 0 || left.z !== 0); turn++) {
    const hit = trace(world.forBodies, to, left, BODY_MARGIN);
    const at = hit ? hit.at : 1;
    to = { x: to.x + left.x * at, y: to.y + left.y * at, z: to.z + left.z * at };
    if (!hit) break;
    met.push(hit.normal);
    if (hit.normal.y > 0) floor = hit.normal;
    left = turned({ x: left.x * (1 - at), y: left.y * (1 - at), z: left.z * (1 - at) }, met, floor);
  }
  return { to, met };
}

/** The rest of a path after meeting these surfaces: along the first of them that keeps clear of the others, else nowhere. */
function turned(path: Vec3, met: readonly Vec3[], floor: Vec3 | undefined): Vec3 {
  for (const normal of met) {
    const into = dot(path, normal);
    const beside = { x: path.x - normal.x * into, y: path.y - normal.y * into, z: path.z - normal.z * into };
    // On the ground the steps count, not the height: a wall across a ramp doesn't lift anybody.
    const v = normal.y > 0 ? along(normal, path) : floor ? along(floor, beside) : beside;
    if (met.every((other) => dot(v, other) >= -1e-9)) return v;
  }
  return NOWHERE;
}

/** The same steps along the ground, following a surface that a player can stand on. A fall ends there. */
function along(normal: Vec3, { x, z }: { readonly x: number; readonly z: number }): Vec3 {
  return { x, y: -(normal.x * x + normal.z * z) / normal.y, z };
}

/** The input's direction at running speed. No direction is faster than another. */
function cappedMove({ move }: PlayerInput3d, pace: number): { x: number; z: number } {
  const x = finiteOr(move.x, 0);
  const z = finiteOr(move.z, 0);
  const speed = (pace * PLAYER_SPEED) / Math.max(1, Math.sqrt(x * x + z * z));
  return { x: x * speed, z: z * speed };
}

function aimOf(body: Body, input: PlayerInput3d): { yaw: number; pitch: number } {
  return { yaw: clamp(finiteOr(input.yaw, body.yaw), Math.PI), pitch: clamp(finiteOr(input.pitch, body.pitch), MAX_PITCH) };
}

const clamp = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));
const finiteOr = (value: number, otherwise: number) => (Number.isFinite(value) ? value : otherwise);
