/**
 * What a bot does next in the 3D mode (BOT-10, S8-T10). As in Classic (decide.ts) it is a
 * pure function of the state and its memory, knows the others only as they were a
 * reaction time ago, and sends the same input a human would.
 *
 * It goes where the NavMap leads, opening doors on the way, and shoots only at somebody it
 * has a clear line to: standing still and through the scope where its gun needs that.
 */
import {
  ACTION_FIRE,
  ACTION_JUMP,
  ACTION_RELOAD,
  ACTION_SCOPE,
  ACTION_USE,
  DOOR_COOLDOWN_TICKS,
  EYE_HEIGHT,
  GUNS_3D,
  LASER_RANGE,
  MAX_PITCH,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  SETTLE_PER_TICK,
  TICK_RATE,
  doorInReach,
  isOutsideZone3d,
  isScoped,
  nextRandom,
  nextZoneShrink3d,
  recoilAt,
  recoilOffset3d,
  trace,
  worldWithDoors,
  type GameState3d,
  type GunId,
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
import { MUCH_CLOSER, STEADY, drifting, errorAt, turned, wrapAngle, type Drift } from "./motion.js";
import { steerTo, type NavMap } from "./nav.js";
import { TACTICS_3D } from "./weapons.js";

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
/** Ticks it takes to stand steady after running. */
const SETTLE_TICKS = 1 / SETTLE_PER_TICK;
/** A sniper goes to a raised spot this near, gives up on the way after 10 s, looks out for 2 s, and then not again for 20 s. */
const PERCH_DISTANCE = 900;
const PERCH_WALK_TICKS = 10 * TICK_RATE;
const PERCH_WAIT_TICKS = 2 * TICK_RATE;
const PERCH_PAUSE_TICKS = 20 * TICK_RATE;
/** It goes this many places on in one straight line, at most. That takes 0.8 s, and then it thinks again. */
const LONGEST_LEG = 6;
/** Round its target it heads for a place this far off, if there is room, and looks for the next one after so many ticks. That makes a curve. */
const CIRCLE_REACHES = [160, 120, 80];
const CIRCLE_TICKS = 5;
/** It goes on circling until its target is this much further off than the distance to close in to. Otherwise it would change its mind at every step there. */
const WELL_BEYOND = 1.3;
/** After a few shots from one spot it runs for this long, and shoots on the way at somebody who isn't much further off than its gun is good for. */
const RUN_TICKS = [15, 35] as const;
const RUN_AND_SHOOT = 1.5;
/** It keeps its eyes on where it last saw somebody for this long. */
const WATCH_TICKS = 20;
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
  /** How far off its aim is. */
  readonly drift: Drift;
  /** How long after the gun is ready the next shot comes. */
  readonly fireDelay: number;
  /** Shots it still fires from where it stands, or 0 if it has just come there, and until when it runs after them. */
  readonly shotsHere: number;
  readonly runUntil: number;
  /** Who it saw last, and until when it watches the spot after losing sight of them. */
  readonly targetId: PlayerId | undefined;
  readonly watchUntil: number;
  /** The last enemy shot it noticed, by the tick the shooter can fire again. */
  readonly noticedShot: number;
  /** The place it is walking or jumping to. In the air it keeps to it. */
  readonly goal: number | undefined;
  /** From then on it may turn off before it is there. Only while it circles its target. */
  readonly turnAt: number;
  /** Where it was in the last tick, and for how long it hasn't moved although it wanted to. */
  readonly last: Vec3 | undefined;
  readonly stuckTicks: number;
  /** Until then it goes to `goal`, whatever the route says. */
  readonly detourUntil: number;
  readonly huntUntil: number;
  /** Until then it goes to the centre, unless it sees somebody. */
  readonly regroupUntil: number;
  /** The raised spot it is going to or standing on, until when, and from when on it may look for another. */
  readonly perch: number | undefined;
  readonly perchUntil: number;
  readonly perchAgainAt: number;
  readonly onPerch: boolean;
}

export function createBotMemory3d(id: PlayerId, matchSeed: number, difficulty: BotDifficulty): BotMemory3d {
  let seed = matchSeed | 0;
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 0x01000193);
  const [min, max] = difficulty.reactionTicks;
  const [roll, afterReaction] = nextRandom({ seed });
  const [side, rng] = nextRandom(afterReaction);
  const memory: BotMemory3d = {
    id,
    difficulty,
    reactionTicks: min + Math.floor(roll * (max - min + 1)),
    rng,
    seq: 0,
    seen: [],
    strafe: side < 0.5 ? 1 : -1,
    strafeUntil: 0,
    drift: STEADY,
    fireDelay: 0,
    shotsHere: 0,
    runUntil: 0,
    targetId: undefined,
    watchUntil: 0,
    noticedShot: 0,
    goal: undefined,
    turnAt: Infinity,
    last: undefined,
    stuckTicks: 0,
    detourUntil: 0,
    huntUntil: 0,
    regroupUntil: 0,
    perch: undefined,
    perchUntil: 0,
    perchAgainAt: 0,
    onPerch: false,
  };
  return withNextShot(memory, "pistol", 0);
}

/** After a shot, at `tick`: when the next one comes, and how far off it will be. */
function withNextShot(memory: BotMemory3d, weapon: GunId, tick: number): BotMemory3d {
  const [side, afterSide] = nextRandom(memory.rng);
  const [up, afterUp] = nextRandom(afterSide);
  const [delay, rng] = nextRandom(afterUp);
  const { aimError3d, fireDelayTicks } = memory.difficulty;
  const fireDelay = Math.floor(delay * (fireDelayTicks + 1));
  // People aim up and down better than sideways: targets run, and rarely jump.
  const error = { yaw: (2 * side - 1) * aimError3d, pitch: ((2 * up - 1) * aimError3d) / 2 };
  return { ...memory, rng, fireDelay, drift: drifting(memory.drift, error, tick, tick + GUNS_3D[weapon].fireIntervalTicks + hesitation(weapon, fireDelay)) };
}

/** Whoever holds the trigger of a fast gun hesitates less. */
const hesitation = (weapon: GunId, fireDelay: number) => Math.floor(fireDelay * Math.min(1, GUNS_3D[weapon].fireIntervalTicks / 10));

/** One shot less from here. After the last it runs for a while. Somebody with a scope has time for that while the gun gets ready. */
function withShotFrom(memory: BotMemory3d, weapon: GunId, tick: number): BotMemory3d {
  const { shotsPerStop: [least, most] } = TACTICS_3D[weapon];
  const [count, afterCount] = nextRandom(memory.rng);
  const [length, rng] = nextRandom(afterCount);
  const shotsHere = (memory.shotsHere || least + Math.floor(count * (most - least + 1))) - 1;
  if (shotsHere > 0 || GUNS_3D[weapon].scope) return { ...memory, rng, shotsHere };
  return { ...memory, rng, shotsHere, runUntil: tick + RUN_TICKS[0] + Math.floor(length * (RUN_TICKS[1] - RUN_TICKS[0] + 1)) };
}

/** The input of one bot for the tick after `state`, and its memory for the next call. Undefined once it is out. */
export function decide3d(world: World3d, nav: NavMap, state: GameState3d, before: BotMemory3d): [input: Input3dMsg | undefined, memory: BotMemory3d] {
  const self = state.players.find((p) => p.id === before.id);
  if (!self?.alive) return [undefined, before];
  const tick = state.tick + 1;
  let memory: BotMemory3d = { ...before, seen: [...before.seen, state].slice(-(before.reactionTicks + 1)) };

  const known = memory.seen[0]!;
  const { target, visible } = chooseTarget(worldWithDoors(world, known.doors), known, self, memory.targetId);
  const seen = visible ? target : undefined;
  if (seen) memory = { ...memory, targetId: seen.id, watchUntil: tick + WATCH_TICKS };
  const gun = GUNS_3D[self.weapon];
  const tactics = TACTICS_3D[self.weapon];
  const away = seen ? distance(self, seen) : Infinity;

  // The gun is ready at fireAt. Where it needs a steady hand, the bot stops a moment earlier, and stays for a few shots.
  const inRange = away <= tactics.fire && self.reloadUntil <= tick;
  const fireAt = self.fireReadyAt + hesitation(self.weapon, memory.fireDelay);
  const runs = tick < memory.runUntil;
  const steady = away > (runs ? RUN_AND_SHOOT : 1) * tactics.steadyBeyond;
  const stops = inRange && steady && !runs && self.grounded && (tick >= fireAt - SETTLE_TICKS || memory.shotsHere > 0);
  let steps: Steps = { move: { x: 0, z: 0 }, jump: false };
  if (stops) memory = { ...memory, stuckTicks: 0 };
  else [memory, steps] = go(world, nav, state, memory, self, target, visible, tick);
  const { move, jump } = steps;
  let actions = jump ? ACTION_JUMP : 0;
  if (gun.scope && seen && inRange) actions |= ACTION_SCOPE;
  if (memory.goal !== undefined && doorInTheWay(world, state, self, nav.places[memory.goal]!, tick)) actions |= ACTION_USE;

  let { yaw, pitch } = self;
  if (seen) {
    const aim = aimAt(self, seen, memory.reactionTicks);
    const scale = tactics.care * Math.min(1, Math.sqrt(LASER_RANGE / away));
    const error = errorAt(memory.drift, tick);
    const climbed = recoilOffset3d(self.weapon, recoilAt(gun, self, tick));
    const held = memory.difficulty.recoilControl;
    const wanted = {
      yaw: wrapAngle(aim.yaw + error.yaw * scale - held * climbed.yaw),
      pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, aim.pitch + error.pitch * scale - held * climbed.pitch)),
    };
    [yaw, pitch] = [turned(self.yaw, wanted.yaw), turned(self.pitch, wanted.pitch)];
    const isOnTarget = yaw === wanted.yaw && pitch === wanted.pitch;
    const isSteady = !steady || (stops && self.unrest <= SETTLE_PER_TICK && (!gun.scope || isScoped(self, tick)));
    if (inRange && tick >= fireAt && isOnTarget && isSteady) {
      actions |= ACTION_FIRE;
      memory = withNextShot(memory, self.weapon, tick);
      if (stops) memory = withShotFrom(memory, self.weapon, tick);
    }
  } else if (tick >= memory.watchUntil) {
    // Nobody in sight: look where it goes.
    if (move.x !== 0 || move.z !== 0) yaw = turned(yaw, Math.atan2(move.z, move.x));
    pitch = turned(pitch, 0);
  }
  const quiet = !seen || away > tactics.fire;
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
  // It has allowed for its reaction time itself, so nothing is to be rewound.
  return [{ seq, move, yaw, pitch, actions, viewTick: tick }, { ...memory, seq, last: { x: self.x, y: self.y, z: self.z } }];
}

/** The nearest enemy in sight, or else the nearest one, to go and look for. While it sees the last one it keeps to them. */
function chooseTarget(world: World3d, known: GameState3d, self: PlayerState3d, last: PlayerId | undefined): { target: PlayerState3d | undefined; visible: boolean } {
  const away = (enemy: PlayerState3d) => distance(self, enemy) * (enemy.id === last ? MUCH_CLOSER : 1);
  const enemies = known.players.filter((p) => p.alive && p.id !== self.id).sort((a, b) => away(a) - away(b) || (a.id < b.id ? -1 : 1));
  const visible = enemies.find((enemy) => hasLineTo(world, self, enemy));
  return { target: visible ?? enemies[0], visible: visible !== undefined };
}

function hasLineTo(world: World3d, self: Vec3, enemy: Vec3): boolean {
  const eye = { x: self.x, y: self.y + EYE_HEIGHT, z: self.z };
  return VISIBLE_AT.some((height) => trace(world.forPoints, eye, { x: enemy.x - eye.x, y: enemy.y + height - eye.y, z: enemy.z - eye.z }, 0) === null);
}

/** At the middle of the body, where a running target will be in the tick of the shot. */
function aimAt(self: PlayerState3d, target: PlayerState3d, reactionTicks: number): { yaw: number; pitch: number } {
  const dx = target.x + target.vx * (reactionTicks + 1) - self.x;
  const dz = target.z + target.vz * (reactionTicks + 1) - self.z;
  const up = target.y + PLAYER_HEIGHT / 2 - (self.y + EYE_HEIGHT);
  return { yaw: Math.atan2(dz, dx), pitch: Math.atan2(up, Math.sqrt(dx * dx + dz * dz)) };
}

/** Whether the next place is behind a closed door that it can open now. The ways are those with all doors open. */
function doorInTheWay(world: World3d, { doors }: GameState3d, self: Vec3, goal: Vec3, tick: number): boolean {
  const i = world.map.doors.findIndex(({ min, max }) => goal.x > min.x - PLAYER_RADIUS && goal.x < max.x + PLAYER_RADIUS && goal.z > min.z - PLAYER_RADIUS && goal.z < max.z + PLAYER_RADIUS);
  const door = doors[i];
  return door !== undefined && !door.open && tick >= door.changedAt + DOOR_COOLDOWN_TICKS && doorInReach(world, self) === i;
}

interface Steps {
  readonly move: { readonly x: number; readonly z: number };
  readonly jump: boolean;
}

/** What a bot has to know to take a step. */
interface Walk {
  /** With the doors as they are. */
  readonly world: World3d;
  readonly nav: NavMap;
  readonly self: PlayerState3d;
  /** The place it is at, or passing if it is still on the way to its goal. */
  readonly here: number;
  readonly isOnTheWay: boolean;
  readonly tick: number;
  /** Whether it may go on to a place without thinking again on the way: it is in the zone. */
  usable(place: Vec3): boolean;
}

/** Where to go, most urgent first: into the zone, to a health pickup, to or around the target, to the centre. */
function go(world: World3d, nav: NavMap, state: GameState3d, before: BotMemory3d, self: PlayerState3d, target: PlayerState3d | undefined, visible: boolean, tick: number): [BotMemory3d, Steps] {
  let memory = before;
  // In the air there is nothing to decide.
  if (!self.grounded) return [{ ...memory, stuckTicks: 0 }, { move: memory.goal === undefined ? { x: 0, z: 0 } : steerTo(self, nav.places[memory.goal]!), jump: false }];

  const { match } = state;
  const zone = match && safeZone(world, match, tick);
  const isOut = zone !== null && isOutsideZone3d(zone, self);
  let walk: Walk = { world: worldWithDoors(world, state.doors), nav, self, here: nav.placeAt(self), isOnTheWay: false, tick, usable: (place) => !zone || isOut || !isOutsideZone3d(zone, place) };
  if (memory.goal !== undefined) {
    const goal = nav.places[memory.goal]!;
    if (tick < memory.detourUntil) return [memory, { move: steerTo(self, goal), jump: false }];
    // It finishes each step before it plans the next, and then is at that place, whatever
    // others there are in the cell. Otherwise it can turn back at the edge of a cell for ever.
    // The last tick of a step already belongs to the next one, or it would slow down at every place.
    if (Math.abs(goal.y - self.y) <= MAX_CLIMB) {
      const isOnTheWay = Math.hypot(goal.x - self.x, goal.z - self.z) > PLAYER_SPEED;
      if (isOnTheWay && tick < memory.turnAt) return walkTo(walk, memory, memory.goal);
      walk = isOnTheWay ? { ...walk, isOnTheWay } : { ...walk, here: memory.goal };
    }
  }

  const centre = () => nav.placeAt({ x: nav.centre.x, y: PLAYER_HEIGHT, z: nav.centre.z });
  if (match && zone) {
    if (isOut) return follow(walk, { ...memory, regroupUntil: tick + REGROUP_TICKS }, centre());
    const health = self.hp < memory.difficulty.healthSeekHp ? nearestHealth(match, zone, self) : undefined;
    if (health && !leadsOut(nav, zone, walk.here, nav.placeAt(health))) return follow(walk, memory, nav.placeAt(health), health);
  }
  if (!target || (!visible && tick < memory.regroupUntil)) return follow(walk, memory, centre());

  const { approach, retreat, climbs } = TACTICS_3D[self.weapon];
  if (climbs) {
    const [perched, up] = perch(walk, memory, target, visible);
    memory = perched;
    if (up) return [memory, up];
  }
  const away = distance(self, target);
  if (!visible) memory = { ...memory, huntUntil: tick + HUNT_TICKS };
  const isCircling = memory.turnAt !== Infinity;
  if (!visible || away > (isCircling ? WELL_BEYOND : 1) * approach || (tick < memory.huntUntil && away > approach / 3)) {
    const there = nav.placeAt(target);
    if (zone && self.hp <= LEAVE_ZONE_HP && leadsOut(nav, zone, walk.here, there)) return follow(walk, { ...memory, regroupUntil: tick + REGROUP_TICKS }, centre());
    return follow(walk, memory, there);
  }

  if (tick >= memory.strafeUntil) {
    const [side, afterSide] = nextRandom(memory.rng);
    const [length, rng] = nextRandom(afterSide);
    memory = { ...memory, rng, strafe: side < 0.5 ? 1 : -1, strafeUntil: tick + STRAFE_TICKS + Math.floor(length * STRAFE_TICKS) };
  }
  const quarter = (memory.strafe * Math.PI) / 2;
  const heading = Math.atan2(target.z - self.z, target.x - self.x) + (away < retreat ? 1.5 * quarter : quarter);
  // It must not lead out of the zone, nor behind a corner: from there the bot would only come back.
  const isGood = (place: Vec3) => (!match || !isOutsideZone3d({ ...match.zone, radius: match.zone.radius - PLAYER_RADIUS }, place)) && hasLineTo(walk.world, place, target);
  const around = roundTarget(walk, memory, heading, away, isGood);
  // A dead end: closer to the target for a while, and then the other way round.
  if (around === undefined) return [{ ...memory, strafe: memory.strafe === 1 ? -1 : 1, huntUntil: tick + HUNT_TICKS, goal: walk.here, stuckTicks: 0 }, { move: steerTo(self, nav.places[walk.here]!), jump: false }];
  return walkTo(walk, { ...memory, turnAt: tick + CIRCLE_TICKS }, around);
}

/** The place to head for in about this direction: straight on if there is room, or else a neighbour that can be walked to on the same level. */
function roundTarget({ world, nav, self, here, isOnTheWay }: Walk, { goal }: BotMemory3d, heading: number, away: number, isGood: (place: Vec3) => boolean): number | undefined {
  const fits = (place: Vec3) => Math.cos(Math.atan2(place.z - self.z, place.x - self.x) - heading);
  for (const reach of CIRCLE_REACHES) {
    // Further than this would be past somebody near by, and not round them.
    if (reach > Math.max(80, 0.7 * away)) continue;
    const to = nav.placeAt({ x: self.x + reach * Math.cos(heading), y: self.y, z: self.z + reach * Math.sin(heading) });
    const place = nav.places[to]!;
    if (to !== here && fits(place) > 0.8 && nav.isStraight(world, self, place) && isGood(place)) return to;
  }
  if (isOnTheWay) return goal;
  let best: number | undefined;
  let bestMatch = 0.5;
  for (const { to, jump } of nav.links[here]!) {
    const place = nav.places[to]!;
    if (jump || Math.abs(place.y - self.y) > MAX_CLIMB || fits(place) <= bestMatch || !isGood(place)) continue;
    [best, bestMatch] = [to, fits(place)];
  }
  return best;
}

/** To a raised spot near by, for a look around, while nobody is in sight. No steps if it has none in mind. */
function perch(walk: Walk, before: BotMemory3d, target: PlayerState3d, visible: boolean): [BotMemory3d, Steps?] {
  const { nav, self, here, tick, usable } = walk;
  let memory = before;
  if (visible) return [memory];
  if (memory.perch === undefined && tick >= memory.perchAgainAt) {
    // Of those near by, the one closest to the target: that is the edge towards them.
    let best: number | undefined;
    for (const i of nav.raised) {
      const place = nav.places[i]!;
      if (distance(self, place) < PERCH_DISTANCE && usable(place) && (best === undefined || distance(target, place) < distance(target, nav.places[best]!))) best = i;
    }
    memory = { ...memory, perch: best, perchUntil: tick + PERCH_WALK_TICKS, perchAgainAt: tick + PERCH_PAUSE_TICKS, onPerch: false };
  }
  if (memory.perch === undefined) return [memory];
  if (tick >= memory.perchUntil || !usable(nav.places[memory.perch]!)) return [{ ...memory, perch: undefined }];
  if (here !== memory.perch) return follow(walk, memory, memory.perch);
  if (!memory.onPerch) memory = { ...memory, onPerch: true, perchUntil: tick + PERCH_WAIT_TICKS };
  return [{ ...memory, stuckTicks: 0 }, { move: steerTo(self, nav.places[here]!), jump: false }];
}

/** Whether the next step on the way to a place is out of the zone. */
function leadsOut(nav: NavMap, zone: Zone3d, here: number, destination: number): boolean {
  const link = nav.next(here, destination);
  return link !== undefined && isOutsideZone3d(zone, nav.places[link.to]!);
}

/** On along the route to a place. `spot` is the exact point to go to in the end. */
function follow(walk: Walk, before: BotMemory3d, destination: number, spot: Vec3 = walk.nav.places[destination]!): [BotMemory3d, Steps] {
  const { nav, self, here } = walk;
  const memory = { ...before, turnAt: Infinity };
  const link = nav.next(here, destination);
  if (!link) return [{ ...memory, goal: undefined, stuckTicks: 0 }, { move: steerTo(self, spot), jump: false }];
  const start = nav.places[here]!;
  const atStart = Math.abs(start.x - self.x) + Math.abs(start.z - self.z) < 1;
  // The ways, and jumps above all, are only known to work from the middle of a place.
  if (link.jump) return atStart ? [{ ...memory, goal: link.to, stuckTicks: 0 }, { move: steerTo(self, nav.places[link.to]!), jump: true }] : walkTo(walk, memory, here);
  const isOnIt = atStart || memory.goal === link.to;
  return walkTo(walk, memory, endOfLeg(walk, destination) ?? (isOnIt ? link.to : here));
}

/** How far along the route it can run straight on. People don't go from square to square. Undefined where the ground isn't level. */
function endOfLeg({ world, nav, self, here, usable }: Walk, destination: number): number | undefined {
  let end: number | undefined;
  for (let i = 0; i < LONGEST_LEG; i++) {
    const link = nav.next(end ?? here, destination);
    if (!link || link.jump) break;
    const place = nav.places[link.to]!;
    if ((end !== undefined && !usable(place)) || !nav.isStraight(world, self, place)) break;
    end = link.to;
  }
  return end;
}

function walkTo({ nav, self, here, tick }: Walk, memory: BotMemory3d, goal: number): [BotMemory3d, Steps] {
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
function safeZone({ map }: World3d, match: MatchState3d, tick: number): Zone3d {
  const elapsed = tick - match.startTick;
  const shrink = nextZoneShrink3d(map, elapsed);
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
