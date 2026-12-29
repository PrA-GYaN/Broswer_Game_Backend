/**
 * What a bot does next in the 3D mode (BOT-10, S8-T10). As in Classic (decide.ts) it is a
 * pure function of the state and its memory, knows the others only as they were a
 * reaction time ago, and sends the same input a human would.
 *
 * It goes where the NavMap leads, and shoots only at somebody it has a clear line to.
 */
import {
  ACTION_FIRE,
  ACTION_JUMP,
  ACTION_RELOAD,
  EYE_HEIGHT,
  GUNS_3D,
  LASER_RANGE,
  MAX_PITCH,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  TICK_RATE,
  isOutsideZone3d,
  nextRandom,
  nextZoneShrink3d,
  trace,
  type GameState3d,
  type MatchState3d,
  type PlayerId,
  type PlayerState3d,
  type RngState,
  type Vec3,
  type World3d,
  type Zone3d,
} from "@pragyan0000/arena-game-core";
import type { Input3dMsg } from "@pragyan0000/arena-protocol";
import type { BotDifficulty } from "./difficulty.js";
import { steerTo, type NavMap } from "./nav.js";
import { TACTICS_3D, flightOf3d } from "./weapons.js";

const SHRINK_WARNING_TICKS = 6 * TICK_RATE;
const ZONE_MARGIN = 2 * PLAYER_RADIUS;
const RELOAD_BELOW = 0.5;
/** It circles the same way round for 1 to 2 s. */
const STRAFE_TICKS = TICK_RATE;
/** A shot aimed closer than this to the bot, in radians, is one to dodge. */
const THREAT_ANGLE = 0.3;
/** Below this HP it doesn't follow anybody out of the zone. */
const LEAVE_ZONE_HP = 60;
/** After this long without getting anywhere it tries another way. */
const STUCK_TICKS = 15;
/** Once it has lost sight of its target it closes in for this long, also when it sees them again. Otherwise two bots peek round one corner for ever. */
const HUNT_TICKS = 1.5 * TICK_RATE;
/** Out of the zone's edge it goes on to the centre for this long. Otherwise it would turn back to its target at once, and out again. */
const REGROUP_TICKS = 3 * TICK_RATE;
/** Neighbouring places on a ramp are 20 apart in height. More than this is another level. */
const MAX_CLIMB = 30;
/** The parts of a body a bot looks for, above the feet. */
const VISIBLE_AT = [PLAYER_HEIGHT / 2, PLAYER_HEIGHT - 10];

/** Everything a 3D bot carries from one tick to the next. Never changed in place. */
export interface BotMemory3d {
  readonly id: PlayerId;
  readonly difficulty: BotDifficulty;
  readonly reactionTicks: number;
  readonly rng: RngState;
  readonly seq: number;
  /** The last states it saw, oldest first. */
  readonly seen: readonly GameState3d[];
  readonly strafe: 1 | -1;
  readonly strafeUntil: number;
  /** The next shot: how far off it will be, sideways and up, and how long after the gun is ready it comes. */
  readonly aimOffset: { readonly yaw: number; readonly pitch: number };
  readonly fireDelay: number;
  /** The last enemy shot it noticed, by the tick the shooter can fire again. */
  readonly noticedShot: number;
  /** The place it is walking or jumping to. In the air it keeps to it. */
  readonly goal: number | undefined;
  /** Where it was in the last tick, and for how long it hasn't moved although it wanted to. */
  readonly last: Vec3 | undefined;
  readonly stuckTicks: number;
  /** Until then it goes to `goal`, whatever the route says. */
  readonly detourUntil: number;
  readonly huntUntil: number;
  /** Until then it goes to the centre, unless it sees somebody. */
  readonly regroupUntil: number;
}

export function createBotMemory3d(id: PlayerId, matchSeed: number, difficulty: BotDifficulty): BotMemory3d {
  let seed = matchSeed | 0;
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 0x01000193);
  const [min, max] = difficulty.reactionTicks;
  const [roll, afterReaction] = nextRandom({ seed });
  const [side, rng] = nextRandom(afterReaction);
  return withNextShot({
    id,
    difficulty,
    reactionTicks: min + Math.floor(roll * (max - min + 1)),
    rng,
    seq: 0,
    seen: [],
    strafe: side < 0.5 ? 1 : -1,
    strafeUntil: 0,
    aimOffset: { yaw: 0, pitch: 0 },
    fireDelay: 0,
    noticedShot: 0,
    goal: undefined,
    last: undefined,
    stuckTicks: 0,
    detourUntil: 0,
    huntUntil: 0,
    regroupUntil: 0,
  });
}

function withNextShot(memory: BotMemory3d): BotMemory3d {
  const [side, afterSide] = nextRandom(memory.rng);
  const [up, afterUp] = nextRandom(afterSide);
  const [delay, rng] = nextRandom(afterUp);
  const { aimError, fireDelayTicks } = memory.difficulty;
  // People aim up and down better than sideways: targets run, and rarely jump.
  return { ...memory, rng, aimOffset: { yaw: (2 * side - 1) * aimError, pitch: ((2 * up - 1) * aimError) / 2 }, fireDelay: Math.floor(delay * (fireDelayTicks + 1)) };
}

/** The input of one bot for the tick after `state`, and its memory for the next call. Undefined once it is out. */
export function decide3d(world: World3d, nav: NavMap, state: GameState3d, before: BotMemory3d): [input: Input3dMsg | undefined, memory: BotMemory3d] {
  const self = state.players.find((p) => p.id === before.id);
  if (!self?.alive) return [undefined, before];
  const tick = state.tick + 1;
  let memory: BotMemory3d = { ...before, seen: [...before.seen, state].slice(-(before.reactionTicks + 1)) };

  const { target, visible } = chooseTarget(world, memory.seen[0]!, self);
  const seen = visible ? target : undefined;
  const [moved, { move, jump }] = go(nav, state, memory, self, target, visible, tick);
  memory = moved;
  let actions = jump ? ACTION_JUMP : 0;

  const gun = GUNS_3D[self.weapon];
  const tactics = TACTICS_3D[self.weapon];
  let { yaw, pitch } = self;
  if (seen) {
    const away = distance(self, seen);
    const aim = aimAt(self, seen, memory.reactionTicks);
    const scale = Math.min(1, LASER_RANGE / away);
    yaw = wrapAngle(aim.yaw + memory.aimOffset.yaw * scale);
    pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, aim.pitch + memory.aimOffset.pitch * scale));
    const delay = Math.floor(memory.fireDelay * Math.min(1, gun.fireIntervalTicks / 10));
    if (away <= tactics.fire && tick >= self.fireReadyAt + delay && tick >= self.reloadUntil) {
      actions |= ACTION_FIRE;
      memory = withNextShot(memory);
    }
  } else if (move.x !== 0 || move.z !== 0) {
    // Nobody in sight: look where it goes.
    yaw = Math.atan2(move.z, move.x);
    pitch = 0;
  }
  const quiet = !seen || distance(self, seen) > tactics.fire;
  if (quiet && self.reloadUntil === 0 && self.ammo < RELOAD_BELOW * gun.magazine) actions |= ACTION_RELOAD;

  if (seen && seen.fireReadyAt > memory.noticedShot) {
    memory = { ...memory, noticedShot: seen.fireReadyAt };
    const atMe = Math.abs(wrapAngle(seen.yaw - Math.atan2(self.z - seen.z, self.x - seen.x))) < THREAT_ANGLE;
    if (atMe && self.grounded) {
      const [roll, rng] = nextRandom(memory.rng);
      memory = { ...memory, rng };
      if (roll < memory.difficulty.dodgeChance) actions |= ACTION_JUMP;
    }
  }

  const seq = memory.seq + 1;
  return [{ seq, move, yaw, pitch, actions }, { ...memory, seq, last: { x: self.x, y: self.y, z: self.z } }];
}

/** The nearest enemy in sight, or else the nearest one, to go and look for. */
function chooseTarget(world: World3d, known: GameState3d, self: PlayerState3d): { target: PlayerState3d | undefined; visible: boolean } {
  const enemies = known.players.filter((p) => p.alive && p.id !== self.id).sort((a, b) => distance(self, a) - distance(self, b) || (a.id < b.id ? -1 : 1));
  const visible = enemies.find((enemy) => hasLineTo(world, self, enemy));
  return { target: visible ?? enemies[0], visible: visible !== undefined };
}

function hasLineTo(world: World3d, self: Vec3, enemy: Vec3): boolean {
  const eye = { x: self.x, y: self.y + EYE_HEIGHT, z: self.z };
  return VISIBLE_AT.some((height) => trace(world.forPoints, eye, { x: enemy.x - eye.x, y: enemy.y + height - eye.y, z: enemy.z - eye.z }, 0) === null);
}

/** Ahead of a running target, and above it by what the bullet falls on the way. */
function aimAt(self: PlayerState3d, target: PlayerState3d, reactionTicks: number): { yaw: number; pitch: number } {
  let flight = flightOf3d(self.weapon, distance(self, target));
  let [dx, dz] = [0, 0];
  for (let i = 0; i < 2; i++) {
    const ahead = reactionTicks + flight.ticks;
    dx = target.x + target.vx * ahead - self.x;
    dz = target.z + target.vz * ahead - self.z;
    flight = flightOf3d(self.weapon, Math.sqrt(dx * dx + dz * dz + (target.y - self.y) ** 2));
  }
  const up = target.y + PLAYER_HEIGHT / 2 - (self.y + EYE_HEIGHT) + flight.drop;
  return { yaw: Math.atan2(dz, dx), pitch: Math.atan2(up, Math.sqrt(dx * dx + dz * dz)) };
}

interface Steps {
  readonly move: { readonly x: number; readonly z: number };
  readonly jump: boolean;
}

/** Where to go, most urgent first: into the zone, to a health pickup, to or around the target, to the centre. */
function go(nav: NavMap, state: GameState3d, before: BotMemory3d, self: PlayerState3d, target: PlayerState3d | undefined, visible: boolean, tick: number): [BotMemory3d, Steps] {
  let memory = before;
  // In the air there is nothing to decide.
  if (!self.grounded) return [{ ...memory, stuckTicks: 0 }, { move: memory.goal === undefined ? { x: 0, z: 0 } : steerTo(self, nav.places[memory.goal]!), jump: false }];

  let here = nav.placeAt(self);
  if (memory.goal !== undefined) {
    const goal = nav.places[memory.goal]!;
    if (tick < memory.detourUntil) return [memory, { move: steerTo(self, goal), jump: false }];
    // It finishes each step before it plans the next, and then is at that place, whatever
    // others there are in the cell. Otherwise it can turn back at the edge of a cell for ever.
    if (Math.abs(goal.y - self.y) <= MAX_CLIMB) {
      if (Math.abs(goal.x - self.x) + Math.abs(goal.z - self.z) > 1) return walkTo(nav, memory, self, here, memory.goal, tick);
      here = memory.goal;
    }
  }

  const { match } = state;
  const centre = () => nav.placeAt({ x: nav.centre.x, y: PLAYER_HEIGHT, z: nav.centre.z });
  const zone = match && safeZone(match, tick);
  if (match && zone) {
    if (isOutsideZone3d(zone, self)) return follow(nav, { ...memory, regroupUntil: tick + REGROUP_TICKS }, self, here, centre(), tick);
    const health = self.hp < memory.difficulty.healthSeekHp ? nearestHealth(match, zone, self) : undefined;
    if (health && !leadsOut(nav, zone, here, nav.placeAt(health))) return follow(nav, memory, self, here, nav.placeAt(health), tick, health);
  }
  if (!target || (!visible && tick < memory.regroupUntil)) return follow(nav, memory, self, here, centre(), tick);

  const { approach, retreat } = TACTICS_3D[self.weapon];
  const away = distance(self, target);
  if (!visible) memory = { ...memory, huntUntil: tick + HUNT_TICKS };
  if (!visible || away > approach || (tick < memory.huntUntil && away > approach / 3)) {
    const there = nav.placeAt(target);
    if (zone && self.hp <= LEAVE_ZONE_HP && leadsOut(nav, zone, here, there)) return follow(nav, { ...memory, regroupUntil: tick + REGROUP_TICKS }, self, here, centre(), tick);
    return follow(nav, memory, self, here, there, tick);
  }

  if (tick >= memory.strafeUntil) {
    const [side, afterSide] = nextRandom(memory.rng);
    const [length, rng] = nextRandom(afterSide);
    memory = { ...memory, rng, strafe: side < 0.5 ? 1 : -1, strafeUntil: tick + STRAFE_TICKS + Math.floor(length * STRAFE_TICKS) };
  }
  const quarter = (memory.strafe * Math.PI) / 2;
  const heading = Math.atan2(target.z - self.z, target.x - self.x) + (away < retreat ? 1.5 * quarter : quarter);
  // Only to a place that can be walked to, on the same level and in the zone.
  let best: number | undefined;
  let bestMatch = 0.3;
  for (const { to, jump } of nav.links[here]!) {
    const place = nav.places[to]!;
    if (jump || Math.abs(place.y - self.y) > MAX_CLIMB || (match && isOutsideZone3d({ ...match.zone, radius: match.zone.radius - PLAYER_RADIUS }, place))) continue;
    const direction = Math.atan2(place.z - self.z, place.x - self.x);
    const fits = Math.cos(direction - heading);
    if (fits > bestMatch) [best, bestMatch] = [to, fits];
  }
  // A dead end: closer to the target for a while, and then the other way round.
  if (best === undefined) return [{ ...memory, strafe: memory.strafe === 1 ? -1 : 1, huntUntil: tick + HUNT_TICKS, goal: here, stuckTicks: 0 }, { move: steerTo(self, nav.places[here]!), jump: false }];
  return walkTo(nav, memory, self, here, best, tick);
}

/** Whether the next step on the way to a place is out of the zone. */
function leadsOut(nav: NavMap, zone: Zone3d, here: number, destination: number): boolean {
  const link = nav.next(here, destination);
  return link !== undefined && isOutsideZone3d(zone, nav.places[link.to]!);
}

/** One step along the route to a place. `spot` is the exact point to go to in the end. */
function follow(nav: NavMap, memory: BotMemory3d, self: PlayerState3d, here: number, destination: number, tick: number, spot: Vec3 = nav.places[destination]!): [BotMemory3d, Steps] {
  const link = nav.next(here, destination);
  if (!link) return [{ ...memory, goal: undefined, stuckTicks: 0 }, { move: steerTo(self, spot), jump: false }];
  if (!link.jump) return walkTo(nav, memory, self, here, link.to, tick);
  // A jump is only known to work from the middle of a place.
  const start = nav.places[here]!;
  const atStart = Math.abs(start.x - self.x) + Math.abs(start.z - self.z) < 1;
  if (!atStart) return walkTo(nav, memory, self, here, here, tick);
  return [{ ...memory, goal: link.to, stuckTicks: 0 }, { move: steerTo(self, nav.places[link.to]!), jump: true }];
}

function walkTo(nav: NavMap, memory: BotMemory3d, self: PlayerState3d, here: number, goal: number, tick: number): [BotMemory3d, Steps] {
  const { last } = memory;
  const still = last !== undefined && Math.abs(last.x - self.x) + Math.abs(last.z - self.z) < 1;
  const stuckTicks = still ? memory.stuckTicks + 1 : 0;
  if (stuckTicks < STUCK_TICKS) return [{ ...memory, goal, stuckTicks }, { move: steerTo(self, nav.places[goal]!), jump: false }];
  // Something is in the way, such as another player or a corner: step aside for a moment.
  const aside = [here, ...nav.links[here]!.filter((link) => !link.jump).map((link) => link.to)];
  const [roll, rng] = nextRandom(memory.rng);
  const other = aside[Math.floor(roll * aside.length)]!;
  return [{ ...memory, rng, goal: other, stuckTicks: 0, detourUntil: tick + 8 }, { move: steerTo(self, nav.places[other]!), jump: false }];
}

/** The zone to stay in: the next one when the shrink is near, and a little smaller than it really is. */
function safeZone(match: MatchState3d, tick: number): Zone3d {
  const elapsed = tick - match.startTick;
  const shrink = nextZoneShrink3d(elapsed);
  const radius = shrink && shrink.elapsed - elapsed <= SHRINK_WARNING_TICKS ? shrink.radius : match.zone.radius;
  return { ...match.zone, radius: radius - ZONE_MARGIN };
}

function nearestHealth(match: MatchState3d, zone: Zone3d, self: Vec3): Vec3 | undefined {
  let nearest: Vec3 | undefined;
  for (const pickup of match.pickups) {
    if (pickup.kind !== "health" || isOutsideZone3d(zone, pickup)) continue;
    if (!nearest || distance(self, pickup) < distance(self, nearest)) nearest = pickup;
  }
  return nearest;
}

function distance(a: Vec3, b: Vec3): number {
  return Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2);
}

/** The same angle in [-π, π], the range the input accepts. */
function wrapAngle(angle: number): number {
  if (angle > Math.PI) return angle - 2 * Math.PI;
  return angle < -Math.PI ? angle + 2 * Math.PI : angle;
}
