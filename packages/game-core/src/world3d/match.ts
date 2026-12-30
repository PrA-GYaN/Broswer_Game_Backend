/**
 * Match rules of the 3D mode (S8-T07). Who is credited, scores, placements and the end are
 * Classic's (../match.ts): use checkMatchEnd, abandonMatch and standings with this state
 * too. Here is what depends on the map: the zone, pickups and falling out.
 */
import { GUNS_3D, PICKUP_REACH_Y } from "./constants.js";
import { HEALTH_PICKUP_HP, MATCH_PICKUPS, MAX_HP, PICKUP_RADIUS, PICKUP_RESPAWN_TICKS, PLAYER_RADIUS, ZONE_DAMAGE_PER_TICK, ZONE_SHRINK_INTERVAL_TICKS } from "../constants.js";
import { eliminate, newParticipants } from "../match.js";
import { nextRandom, type RngState } from "../rng.js";
import type { PickupKind } from "../types.js";
import { hasFallenOut } from "./body.js";
import { openDoors } from "./doors.js";
import type { Map3d } from "./map.js";
import { BODY_MARGIN, trace, type World3d } from "./trace.js";
import type { GameState3d, MatchState3d, Pickup3d, PlayerState3d, Vec3, Zone3d } from "./types.js";

/** The zone after `elapsed` ticks of the match. */
export function zoneAt3d(map: Map3d, elapsed: number): Zone3d {
  const stage = Math.min(Math.floor(elapsed / ZONE_SHRINK_INTERVAL_TICKS), map.zoneRadii.length - 1);
  return { x: map.width / 2, z: map.depth / 2, radius: map.zoneRadii[stage]! };
}

/** The next shrink after `elapsed` ticks: when it comes and the radius it leaves. Null after the last one. */
export function nextZoneShrink3d(map: Map3d, elapsed: number): { readonly elapsed: number; readonly radius: number } | null {
  const stage = Math.floor(elapsed / ZONE_SHRINK_INTERVAL_TICKS) + 1;
  const radius = map.zoneRadii[stage];
  return radius === undefined ? null : { elapsed: stage * ZONE_SHRINK_INTERVAL_TICKS, radius };
}

/** A player is outside once the middle of their feet is, at any height. On the edge is still inside. */
export function isOutsideZone3d(zone: Zone3d, { x, z }: { readonly x: number; readonly z: number }): boolean {
  return (x - zone.x) ** 2 + (z - zone.z) ** 2 > zone.radius * zone.radius;
}

/** Starts a match between the players in the state. The next tick is the first one played. */
export function startMatch3d(world: World3d, state: GameState3d): GameState3d {
  const match: MatchState3d = { startTick: state.tick, zone: zoneAt3d(world.map, 0), participants: newParticipants(state.players), pickups: [], respawns: [], nextPickupId: 1, end: null };
  return spawnPickups(world, { ...state, doors: openDoors(world) }, match, MATCH_PICKUPS);
}

/**
 * Once per tick, after the shots: whoever fell out of the map is dead, the zone shrinks
 * and hurts, then pickups are collected and replaced. Without a running match it changes nothing.
 */
export function updateMatch3d(world: World3d, state: GameState3d): GameState3d {
  if (!state.match || state.match.end) return state;
  const match = { ...state.match, zone: zoneAt3d(world.map, state.tick - state.match.startTick) };
  return respawnPickups(world, collectPickups(applyMapDamage(world, state, match)));
}

/** As in Classic, a shooter who hit the player in this very tick gets the credit, and otherwise nobody. */
function applyMapDamage(world: World3d, state: GameState3d, before: MatchState3d): GameState3d & { match: MatchState3d } {
  let match = before;
  const players = state.players.map((player) => {
    if (!player.alive) return player;
    const damage = hasFallenOut(world, player) ? player.hp : isOutsideZone3d(match.zone, player) ? ZONE_DAMAGE_PER_TICK : 0;
    if (damage === 0) return player;
    const hurt = loseHp3d(player, damage);
    if (!hurt.alive) {
      const shot = match.participants.find((p) => p.id === player.id && p.lastHitAt === state.tick);
      match = eliminate(match, player.id, shot?.lastHitBy ?? null, state.tick);
    }
    return hurt;
  });
  return { ...state, players, match };
}

/** Takes HP from a living player. HP stops at 0, which kills them and ends their reload. */
export function loseHp3d(player: PlayerState3d, damage: number): PlayerState3d {
  const hp = Math.max(0, player.hp - damage);
  return hp > 0 ? { ...player, hp } : { ...player, hp, alive: false, reloadUntil: 0, scopedSince: 0 };
}

function collectPickups(state: GameState3d & { match: MatchState3d }): GameState3d & { match: MatchState3d } {
  const { match } = state;
  let players = state.players;
  const left: Pickup3d[] = [];
  const respawns = [...match.respawns];
  for (const pickup of match.pickups) {
    const collector = collectorOf(pickup, players);
    if (!collector) {
      left.push(pickup);
      continue;
    }
    players = players.map((p) => (p === collector ? applyPickup(p, pickup.kind, state.tick) : p));
    respawns.push({ kind: pickup.kind, at: state.tick + PICKUP_RESPAWN_TICKS });
  }
  return { ...state, players, match: { ...match, pickups: left, respawns } };
}

/** The nearest living player who touches it. */
function collectorOf(pickup: Pickup3d, players: readonly PlayerState3d[]): PlayerState3d | undefined {
  let nearest: PlayerState3d | undefined;
  let nearestDistance = Infinity;
  for (const player of players) {
    const distance = (player.x - pickup.x) ** 2 + (player.z - pickup.z) ** 2;
    if (!player.alive || distance > (PLAYER_RADIUS + PICKUP_RADIUS) ** 2 || Math.abs(player.y - pickup.y) > PICKUP_REACH_Y) continue;
    if (distance < nearestDistance) {
      nearest = player;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** `cooldown_reset` fills the magazine, ends a reload and makes the gun ready. It is used up even if there was no need for it. */
function applyPickup(player: PlayerState3d, kind: PickupKind, tick: number): PlayerState3d {
  if (kind === "health") return { ...player, hp: Math.min(MAX_HP, player.hp + HEALTH_PICKUP_HP) };
  return { ...player, fireReadyAt: Math.min(player.fireReadyAt, tick), ammo: GUNS_3D[player.weapon].magazine, reloadUntil: 0 };
}

function respawnPickups(world: World3d, state: GameState3d & { match: MatchState3d }): GameState3d {
  const { match } = state;
  const due = match.respawns.filter(({ at }) => at <= state.tick);
  if (due.length === 0) return state;
  const respawns = match.respawns.filter(({ at }) => at > state.tick);
  return spawnPickups(world, state, { ...match, respawns }, due.map(({ kind }) => kind));
}

function spawnPickups(world: World3d, state: GameState3d, match: MatchState3d, kinds: readonly PickupKind[]): GameState3d {
  let { rng } = state;
  const taken: Vec3[] = [...match.pickups];
  const spawned = kinds.map((kind, i): Pickup3d => {
    const [place, next] = freePickupPlace(world, rng, match.zone, taken) ?? randomPickupPlace3d(world, rng, match.zone);
    rng = next;
    taken.push(place);
    return { id: match.nextPickupId + i, kind, ...place };
  });
  return { ...state, rng, match: { ...match, pickups: [...match.pickups, ...spawned], nextPickupId: match.nextPickupId + kinds.length } };
}

/** One of the map's own places that is in the zone and has no pickup yet. Undefined if there is none. */
function freePickupPlace({ map }: World3d, rng: RngState, zone: Zone3d, taken: readonly Vec3[]): [place: Vec3, next: RngState] | undefined {
  const free = (map.pickupPlaces ?? []).filter((place) => !isOutsideZone3d(zone, place) && !taken.some(({ x, y, z }) => x === place.x && y === place.y && z === place.z));
  if (free.length === 0) return undefined;
  const [roll, next] = nextRandom(rng);
  return [free[Math.floor(roll * free.length)]!, next];
}

/**
 * A random place in the zone where a player can stand: on the floor, a ramp, a crate or a
 * platform, but not on a wall, which nobody can climb. Drawn until one fits.
 */
export function randomPickupPlace3d(world: World3d, rng: RngState, zone: Zone3d): [place: Vec3, next: RngState] {
  const { width, depth, solids } = world.map;
  const reach = zone.radius - PICKUP_RADIUS;
  const top = Math.max(...solids.map((s) => s.max.y)) + 1;
  const from = (middle: number) => Math.max(PLAYER_RADIUS, middle - reach);
  const span = (middle: number, size: number) => Math.min(size - PLAYER_RADIUS, middle + reach) - from(middle);
  for (let next = rng; ; ) {
    const [rx, afterX] = nextRandom(next);
    const [rz, afterZ] = nextRandom(afterX);
    next = afterZ;
    const x = from(zone.x) + rx * span(zone.x, width);
    const z = from(zone.z) + rz * span(zone.z, depth);
    if ((x - zone.x) ** 2 + (z - zone.z) ** 2 > reach * reach) continue;
    // Let a player fall there from above everything.
    const fall = top - world.map.killY;
    const hit = trace(world.forBodies, { x, y: top, z }, { x: 0, y: -fall, z: 0 }, BODY_MARGIN);
    if (!hit) continue;
    const y = top - fall * hit.at;
    const onWall = solids.some((s) => s.kind === "wall" && Math.abs(s.max.y - y) < 1 && x > s.min.x - PLAYER_RADIUS && x < s.max.x + PLAYER_RADIUS && z > s.min.z - PLAYER_RADIUS && z < s.max.z + PLAYER_RADIUS);
    if (!onWall) return [{ x, y, z }, next];
  }
}
