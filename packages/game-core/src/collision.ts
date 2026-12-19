import { ARENA_HEIGHT, ARENA_WIDTH, COLLISION_ITERATIONS, PLAYER_RADIUS } from "./constants.js";
import type { PlayerState } from "./types.js";

interface Body {
  x: number;
  y: number;
}

const MIN_DISTANCE = 2 * PLAYER_RADIUS;

/**
 * Resolves collisions for one tick (S1-T05). Pure: returns new players.
 *
 * Each pass pushes every overlapping pair of players apart, half each, along
 * the line between their centres, then keeps every player inside the arena.
 * Pairs are visited in the order of `players` (sorted by id in the game
 * state), so the result is the same on every run.
 *
 * Players who were not moved keep their original object.
 */
export function resolveCollisions(players: readonly PlayerState[]): PlayerState[] {
  // Local scratch copies: mutating them is invisible to the caller.
  const bodies: Body[] = players.map((p) => ({ x: p.x, y: p.y }));
  for (let pass = 0; pass < COLLISION_ITERATIONS; pass++) {
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        separate(bodies[i]!, bodies[j]!);
      }
    }
    for (const body of bodies) keepInArena(body);
  }
  return players.map((player, i) => {
    const body = bodies[i]!;
    return body.x === player.x && body.y === player.y ? player : { ...player, x: body.x, y: body.y };
  });
}

function separate(a: Body, b: Body): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distanceSquared = dx * dx + dy * dy;
  if (distanceSquared >= MIN_DISTANCE * MIN_DISTANCE) return;
  if (distanceSquared === 0) {
    // Same spot, so there is no direction to push along: split them along x.
    a.x -= PLAYER_RADIUS;
    b.x += PLAYER_RADIUS;
    return;
  }
  const distance = Math.sqrt(distanceSquared);
  const push = (MIN_DISTANCE - distance) / 2;
  const nx = dx / distance;
  const ny = dy / distance;
  a.x -= nx * push;
  a.y -= ny * push;
  b.x += nx * push;
  b.y += ny * push;
}

function keepInArena(body: Body): void {
  body.x = Math.min(ARENA_WIDTH - PLAYER_RADIUS, Math.max(PLAYER_RADIUS, body.x));
  body.y = Math.min(ARENA_HEIGHT - PLAYER_RADIUS, Math.max(PLAYER_RADIUS, body.y));
}
