import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_RELOAD,
  ACTION_SHIELD,
  LASER_RANGE,
  PLAYER_RADIUS,
  TICK_RATE,
  fireIntervalOf,
  gunOf,
  isOutsideZone,
  nextRandom,
  nextZoneShrink,
  type GameState,
  type MatchState,
  type PlayerId,
  type PlayerState,
  type Zone,
} from "@pragyan0000/arena-game-core";
import type { InputMsg } from "@pragyan0000/arena-protocol";
import { hesitation, withNextShot, type BotMemory } from "./memory.js";
import { EASY_TURN_CLASSIC, MUCH_CLOSER, errorAt, turned, wrapAngle } from "./motion.js";
import { TACTICS, flightTicks } from "./weapons.js";

type Point = { readonly x: number; readonly y: number };
type Axis = -1 | 0 | 1;

/** It heads for the next, smaller zone this long before the shrink. */
const SHRINK_WARNING_TICKS = 5 * TICK_RATE;
/** It stays this far inside the edge of the zone. */
const ZONE_MARGIN = 2 * PLAYER_RADIUS;
/** It reloads early once the magazine is down to this part, if nobody is near enough to shoot at. */
const RELOAD_BELOW = 0.5;
/** A shot aimed closer than this to the bot (in radians) is one to dodge. */
const THREAT_ANGLE = 0.3;
/** It circles the same way round for 1 to 2 s. */
const STRAFE_TICKS = TICK_RATE;
/** It goes on with closing in, circling or backing off until it is this much past the distance for it. Otherwise it would change its mind in every tick there. */
const WELL_BEYOND = 1.15;
/** Fingers hold a key for this long, and longer if the next direction is only an eighth of a turn away: between two of them it would go back and forth. */
const KEEP_TICKS = 4;
const KEEP_NEARLY_RIGHT_TICKS = 10;

/** The input of one bot for the tick after `state`, and its memory for the next call. Undefined once it is out. */
export function decide(state: GameState, before: BotMemory): [input: InputMsg | undefined, memory: BotMemory] {
  const self = state.players.find((p) => p.id === before.id);
  if (!self?.alive) return [undefined, before];

  const tick = state.tick + 1; // the tick the input is judged in
  let memory = remember(state, before);
  const target = nearestEnemy(memory.seen[0]!, self, memory.targetId);
  memory = { ...memory, targetId: target?.id };

  const [steered, goal] = steer(state, memory, self, target, tick);
  memory = keeping(steered, goal, tick);
  let move = memory.keys;
  let actions = 0;

  let aim = self.aim;
  if (target) {
    const at = aimPoint(memory, self, target);
    const away = distance(self, at);
    // A hand is off by a distance on the screen, not by an angle, so far targets are not harder in proportion.
    const error = errorAt(memory.drift, tick).yaw * TACTICS[self.weapon].care * Math.min(1, LASER_RANGE / away);
    const wanted = wrapAngle(angleTo(self, at) + error);
    aim = turned(self.aim, wanted, EASY_TURN_CLASSIC);
    const inRange = away <= TACTICS[self.weapon].fire + PLAYER_RADIUS;
    // On its body is good enough.
    const isOnTarget = Math.abs(wrapAngle(wanted - aim)) <= PLAYER_RADIUS / away;
    if (inRange && isOnTarget && tick >= self.fireReadyAt + hesitation(self.weapon, memory.fireDelay) && tick >= self.reloadUntil) {
      actions |= ACTION_FIRE;
      memory = withNextShot(memory, self.weapon, tick);
    }
  }
  const magazine = gunOf(self)?.magazine ?? 0;
  const quiet = !target || distance(self, target) > TACTICS[self.weapon].fire + PLAYER_RADIUS;
  if (quiet && !(actions & ACTION_FIRE) && self.reloadUntil === 0 && self.ammo < RELOAD_BELOW * magazine) actions |= ACTION_RELOAD;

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

/** The nearest living enemy, where the bot believes them to be, or still the `last` one if nobody is much closer. The arena has no walls, so everybody is visible. */
function nearestEnemy(known: GameState, self: PlayerState, last: PlayerId | undefined): PlayerState | undefined {
  const away = (enemy: PlayerState) => distance(self, enemy) * (enemy.id === last ? MUCH_CLOSER : 1);
  let nearest: PlayerState | undefined;
  for (const enemy of known.players) {
    if (enemy.id === self.id || !enemy.alive) continue;
    if (!nearest || away(enemy) < away(nearest)) nearest = enemy;
  }
  return nearest;
}

/**
 * Where to aim. A laser goes to where the bot last saw the target. A bullet takes its
 * time, so a gun is aimed ahead: to where the target will be when the bullet arrives, if
 * they keep going the way they went when the bot last saw them, a reaction time ago.
 */
function aimPoint(memory: BotMemory, self: PlayerState, target: PlayerState): Point {
  if (self.weapon === "laser") return target;
  const ahead = (ticks: number) => ({ x: target.x + target.vx * ticks, y: target.y + target.vy * ticks });
  // The flight depends on the distance to a place that depends on the flight: two rounds are close enough.
  let point: Point = ahead(memory.reactionTicks);
  for (let i = 0; i < 2; i++) point = ahead(memory.reactionTicks + flightTicks(self.weapon, distance(self, point)));
  return point;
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
  const { approach, retreat } = TACTICS[self.weapon];
  const closesIn = away > approach * (memory.stance === "closing in" ? 1 : WELL_BEYOND);
  if (closesIn) return [{ ...memory, stance: "closing in" }, toward(self, target)];
  const backsOff = away < retreat * (memory.stance === "backing off" ? WELL_BEYOND : 1);
  let next: BotMemory = { ...memory, stance: backsOff ? "backing off" : "circling" };
  if (tick >= memory.strafeUntil) {
    const [side, afterSide] = nextRandom(memory.rng);
    const [length, rng] = nextRandom(afterSide);
    next = { ...next, rng, strafe: side < 0.5 ? 1 : -1, strafeUntil: tick + STRAFE_TICKS + Math.floor(length * STRAFE_TICKS) };
  }
  const quarter = (next.strafe * Math.PI) / 2;
  const heading = angleTo(self, target) + (backsOff ? 1.5 * quarter : quarter);
  const move = inDirection(heading);
  // Circling must not lead out of the zone.
  const ahead = { x: self.x + move.x * ZONE_MARGIN, y: self.y + move.y * ZONE_MARGIN };
  return [next, match && isOutsideZone(match.zone, ahead) ? toward(self, match.zone) : move];
}

/** Holds down the keys for `next`, or for a moment still the last ones. */
function keeping(memory: BotMemory, next: { x: Axis; y: Axis }, tick: number): BotMemory {
  const { keys, keysSince } = memory;
  const isStanding = (keys.x === 0 && keys.y === 0) || (next.x === 0 && next.y === 0);
  const isNearlyRight = Math.abs(next.x - keys.x) + Math.abs(next.y - keys.y) <= 1;
  if (!isStanding && tick < keysSince + (isNearlyRight ? KEEP_NEARLY_RIGHT_TICKS : KEEP_TICKS)) return memory;
  return next.x === keys.x && next.y === keys.y ? memory : { ...memory, keys: next, keysSince: tick };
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
 * something about it: dashes sideways, or raises the shield if it can't and has one. A
 * laser shot, or a bullet from close by, has arrived by then, so this is for the next
 * one. A bullet from further away can still be dodged.
 */
function dodgeShot(before: BotMemory, self: PlayerState, target: PlayerState | undefined, tick: number): [BotMemory, { action: number; move?: { x: Axis; y: Axis } } | undefined] {
  const [memory, from] = noticeShot(before, self, target);
  if (from === undefined) return [memory, undefined];
  const [roll, rng] = nextRandom(memory.rng);
  const next = { ...memory, rng };
  if (roll >= memory.difficulty.dodgeChance) return [next, undefined];
  if (tick >= self.dashReadyAt) return [next, { action: ACTION_DASH, move: inDirection(from + (memory.strafe * Math.PI) / 2) }];
  if (self.weapon === "laser" && tick >= self.shieldReadyAt) return [next, { action: ACTION_SHIELD }];
  return [next, undefined];
}

/** The direction a shot at the bot comes from, if there is one it has not noticed before. */
function noticeShot(memory: BotMemory, self: PlayerState, target: PlayerState | undefined): [BotMemory, from: number | undefined] {
  const known = memory.seen[0]!;
  // Its target pulls the trigger.
  if (target && target.fireReadyAt > memory.noticedShot) {
    const justFired = target.fireReadyAt > known.tick && target.fireReadyAt - fireIntervalOf(target.weapon) > 0;
    const range = gunOf(target)?.range ?? LASER_RANGE;
    const atMe = Math.abs(wrapAngle(target.aim - angleTo(target, self))) < THREAT_ANGLE && distance(self, target) <= range + PLAYER_RADIUS;
    if (justFired && atMe) return [{ ...memory, noticedShot: target.fireReadyAt }, angleTo(self, target)];
  }
  // A bullet of anybody else is on its way.
  const seenBefore = memory.noticedBullet;
  const fresh = known.guns.bullets.filter((b) => b.id > seenBefore);
  if (fresh.length === 0) return [memory, undefined];
  const incoming = fresh.find((b) => {
    if (b.shooterId === self.id || b.shooterId === target?.id) return false;
    const [dx, dy] = [self.x - b.originX, self.y - b.originY];
    const along = dx * b.dirX + dy * b.dirY;
    const aside = Math.abs(dx * b.dirY - dy * b.dirX);
    return aside < 2 * PLAYER_RADIUS && along > b.travelled && along <= (gunOf(b)?.range ?? 0) + PLAYER_RADIUS;
  });
  return [{ ...memory, noticedBullet: fresh.at(-1)!.id }, incoming && Math.atan2(-incoming.dirY, -incoming.dirX)];
}

function distance(a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function angleTo(from: Point, to: Point): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** The movement keys that come closest to a direction: one of eight. */
function inDirection(angle: number): { x: Axis; y: Axis } {
  const axis = (value: number): Axis => (value > 0.38 ? 1 : value < -0.38 ? -1 : 0);
  return { x: axis(Math.cos(angle)), y: axis(Math.sin(angle)) };
}

function toward(from: Point, to: Point): { x: Axis; y: Axis } {
  return distance(from, to) < PLAYER_RADIUS / 2 ? { x: 0, y: 0 } : inDirection(angleTo(from, to));
}
