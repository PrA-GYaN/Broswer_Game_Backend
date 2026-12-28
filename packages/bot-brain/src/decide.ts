import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_SHIELD,
  FIRE_INTERVAL_TICKS,
  LASER_RANGE,
  PLAYER_RADIUS,
  TICK_RATE,
  isOutsideZone,
  nextRandom,
  nextZoneShrink,
  type GameState,
  type MatchState,
  type PlayerState,
  type Zone,
} from "@pragyan0000/arena-game-core";
import type { InputMsg } from "@pragyan0000/arena-protocol";
import { withNextShot, type BotMemory } from "./memory.js";

type Point = { readonly x: number; readonly y: number };
type Axis = -1 | 0 | 1;

/** It heads for the next, smaller zone this long before the shrink. */
const SHRINK_WARNING_TICKS = 5 * TICK_RATE;
/** It stays this far inside the edge of the zone. */
const ZONE_MARGIN = 2 * PLAYER_RADIUS;
/** It closes in on a target down to this distance and backs off below the second one. */
const APPROACH_DISTANCE = 0.75 * LASER_RANGE;
const RETREAT_DISTANCE = 0.4 * LASER_RANGE;
/** A shot aimed closer than this to the bot (in radians) is one to dodge. */
const THREAT_ANGLE = 0.3;
/** It circles the same way round for 1 to 2 s. */
const STRAFE_TICKS = TICK_RATE;

/** The input of one bot for the tick after `state`, and its memory for the next call. Undefined once it is out. */
export function decide(state: GameState, before: BotMemory): [input: InputMsg | undefined, memory: BotMemory] {
  const self = state.players.find((p) => p.id === before.id);
  if (!self?.alive) return [undefined, before];

  const tick = state.tick + 1; // the tick the input is judged in
  let memory = remember(state, before);
  const target = nearestEnemy(memory.seen[0]!, self);

  const [steered, goal] = steer(state, memory, self, target, tick);
  let move = goal;
  let actions = 0;
  memory = steered;

  let aim = self.aim;
  if (target) {
    aim = wrapAngle(angleTo(self, target) + memory.aimOffset);
    const inRange = distance(self, target) <= LASER_RANGE + PLAYER_RADIUS;
    if (inRange && tick >= self.fireReadyAt + memory.fireDelay) {
      actions |= ACTION_FIRE;
      memory = withNextShot(memory);
    }
  }

  const [alert, dodge] = dodgeShot(memory, self, target, tick);
  memory = alert;
  if (dodge) {
    actions |= dodge.action;
    move = dodge.move ?? move;
  }

  const seq = memory.seq + 1;
  return [{ seq, move, aim, actions, viewTick: state.tick }, { ...memory, seq }];
}

function remember(state: GameState, memory: BotMemory): BotMemory {
  const seen = [...memory.seen, state].slice(-(memory.reactionTicks + 1));
  return { ...memory, seen };
}

/** The nearest living enemy, where the bot believes them to be. The arena has no walls, so everybody is visible. */
function nearestEnemy(known: GameState, self: PlayerState): PlayerState | undefined {
  let nearest: PlayerState | undefined;
  for (const enemy of known.players) {
    if (enemy.id === self.id || !enemy.alive) continue;
    if (!nearest || distance(self, enemy) < distance(self, nearest)) nearest = enemy;
  }
  return nearest;
}

/** Where to go, most urgent first: into the zone, to a health pickup, around the target, to the centre. */
function steer(state: GameState, memory: BotMemory, self: PlayerState, target: PlayerState | undefined, tick: number): [BotMemory, { x: Axis; y: Axis }] {
  const { match } = state;
  if (match) {
    const zone = safeZone(match, tick);
    if (isOutsideZone(zone, self)) return [memory, toward(self, zone)];
    const health = self.hp < memory.difficulty.healthSeekHp ? nearestHealth(match, zone, self) : undefined;
    if (health) return [memory, toward(self, health)];
  }
  if (!target) return [memory, match ? toward(self, match.zone) : { x: 0, y: 0 }];

  const away = distance(self, target);
  if (away > APPROACH_DISTANCE) return [memory, toward(self, target)];
  let next = memory;
  if (tick >= memory.strafeUntil) {
    const [side, afterSide] = nextRandom(memory.rng);
    const [length, rng] = nextRandom(afterSide);
    next = { ...memory, rng, strafe: side < 0.5 ? 1 : -1, strafeUntil: tick + STRAFE_TICKS + Math.floor(length * STRAFE_TICKS) };
  }
  const quarter = (next.strafe * Math.PI) / 2;
  const heading = angleTo(self, target) + (away < RETREAT_DISTANCE ? 1.5 * quarter : quarter);
  const move = inDirection(heading);
  // Circling must not lead out of the zone.
  const ahead = { x: self.x + move.x * ZONE_MARGIN, y: self.y + move.y * ZONE_MARGIN };
  return [next, match && isOutsideZone(match.zone, ahead) ? toward(self, match.zone) : move];
}

/** The zone to stay in: the next one when the shrink is near, and a little smaller than it really is. */
function safeZone(match: MatchState, tick: number): Zone {
  const elapsed = tick - match.startTick;
  const shrink = nextZoneShrink(elapsed);
  const radius = shrink && shrink.elapsed - elapsed <= SHRINK_WARNING_TICKS ? shrink.radius : match.zone.radius;
  return { ...match.zone, radius: radius - ZONE_MARGIN };
}

function nearestHealth(match: MatchState, zone: Zone, self: PlayerState): Point | undefined {
  let nearest: Point | undefined;
  for (const pickup of match.pickups) {
    if (pickup.kind !== "health" || isOutsideZone(zone, pickup)) continue;
    if (!nearest || distance(self, pickup) < distance(self, nearest)) nearest = pickup;
  }
  return nearest;
}

/**
 * Notices a shot at itself a reaction time after it was fired, and sometimes does
 * something about the next one: dashes sideways, or raises the shield if it can't.
 */
function dodgeShot(memory: BotMemory, self: PlayerState, target: PlayerState | undefined, tick: number): [BotMemory, { action: number; move?: { x: Axis; y: Axis } } | undefined] {
  if (!target || target.fireReadyAt <= memory.noticedShot) return [memory, undefined];
  const justFired = target.fireReadyAt > memory.seen[0]!.tick && target.fireReadyAt - FIRE_INTERVAL_TICKS > 0;
  const atMe = Math.abs(wrapAngle(target.aim - angleTo(target, self))) < THREAT_ANGLE && distance(self, target) <= LASER_RANGE + PLAYER_RADIUS;
  if (!justFired || !atMe) return [memory, undefined];
  const [roll, rng] = nextRandom(memory.rng);
  const next = { ...memory, rng, noticedShot: target.fireReadyAt };
  if (roll >= memory.difficulty.dodgeChance) return [next, undefined];
  if (tick >= self.dashReadyAt) return [next, { action: ACTION_DASH, move: inDirection(angleTo(self, target) + (memory.strafe * Math.PI) / 2) }];
  if (tick >= self.shieldReadyAt) return [next, { action: ACTION_SHIELD }];
  return [next, undefined];
}

function distance(a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function angleTo(from: Point, to: Point): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** The same angle in [-π, π], the range InputMsg accepts. */
function wrapAngle(angle: number): number {
  if (angle > Math.PI) return angle - 2 * Math.PI;
  return angle < -Math.PI ? angle + 2 * Math.PI : angle;
}

/** The movement keys that come closest to a direction: one of eight. */
function inDirection(angle: number): { x: Axis; y: Axis } {
  const axis = (value: number): Axis => (value > 0.38 ? 1 : value < -0.38 ? -1 : 0);
  return { x: axis(Math.cos(angle)), y: axis(Math.sin(angle)) };
}

function toward(from: Point, to: Point): { x: Axis; y: Axis } {
  return distance(from, to) < PLAYER_RADIUS / 2 ? { x: 0, y: 0 } : inDirection(angleTo(from, to));
}
