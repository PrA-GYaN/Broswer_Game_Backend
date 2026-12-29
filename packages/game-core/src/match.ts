/**
 * Match rules (Sprint 4, ADR-011): the zone's damage, pickups, who is credited
 * with an elimination, scores, placements and the end. Pure functions; time is
 * counted in ticks from the start of the match.
 *
 * The game server calls startMatch once, then updateMatch and checkMatchEnd at
 * the end of every tick. The browser client needs none of them.
 */
import { loseHp } from "./combat.js";
import {
  ELIMINATION_SCORE,
  LAST_STANDING_SCORE,
  MATCH_TICKS,
  MATCH_PICKUPS,
  PICKUP_RESPAWN_TICKS,
  SURVIVAL_SCORE_PER_SECOND,
  TICK_RATE,
  ZONE_DAMAGE_PER_TICK,
} from "./constants.js";
import { applyPickup, collectorOf, randomPickupPlace } from "./pickups.js";
import type { GameState, MatchState, Participant, Pickup, PickupKind, PlayerId, PlayerState, Standing } from "./types.js";
import { isOutsideZone, zoneAt } from "./zone.js";

/** The part of a match that is about who is in it and how they do. Classic and the 3D mode (world3d/match.ts) share these rules. */
export type Contest = Pick<MatchState, "startTick" | "participants" | "end">;
type Health = Pick<PlayerState, "id" | "hp" | "alive">;

export function newParticipants(players: ReadonlyArray<{ readonly id: PlayerId }>): Participant[] {
  return players.map(({ id }) => ({ id, eliminations: 0, deaths: 0, damageDealt: 0, eliminatedAt: null, lastHitBy: null, lastHitAt: 0 }));
}

/** Starts a match between the players in the state. The next tick is the first one played. */
export function startMatch(state: GameState): GameState {
  const match: MatchState = { startTick: state.tick, zone: zoneAt(0), participants: newParticipants(state.players), pickups: [], respawns: [], nextPickupId: 1, end: null };
  return spawnPickups({ ...state, match }, match, MATCH_PICKUPS);
}

/**
 * Step 6 of the server tick: the zone shrinks and hurts, then pickups are
 * collected and replaced. Without a running match it changes nothing.
 */
export function updateMatch(state: GameState): GameState {
  if (!state.match || state.match.end) return state;
  const match = { ...state.match, zone: zoneAt(state.tick - state.match.startTick) };
  return respawnPickups(collectPickups(applyZoneDamage({ ...state, match }, match)));
}

/** Step 8 of the server tick: ends the match when one player or none is left, or time is up. It can only end once. */
export function checkMatchEnd<S extends { readonly tick: number; readonly match: Contest | null }>(state: S): S {
  const { tick, match } = state;
  if (!match || match.end) return state;
  const reason = remaining(match) <= 1 ? "elimination" : tick - match.startTick >= MATCH_TICKS ? "time" : undefined;
  return reason ? { ...state, match: { ...match, end: { tick, reason } } } : state;
}

/**
 * Ends a match that nobody watches any more, because every human has left, so that it
 * has standings. If the next tick would have ended it by the rules, that is how it ends.
 */
export function abandonMatch<S extends { readonly tick: number; readonly match: Contest | null }>(state: S): S {
  const next = checkMatchEnd({ ...state, tick: state.tick + 1 });
  if (!next.match || next.match.end) return next;
  return { ...next, match: { ...next.match, end: { tick: next.tick, reason: "abandoned" } } };
}

/**
 * Every participant's score, and once the match is over their placement, sorted
 * by id. Until then the score is what they have so far.
 *
 * Players still in the running rank above the others and are ordered by score.
 * The others are ordered by how long they lasted. Equal players share a
 * placement, and the next one is skipped (1, 1, 3).
 */
export function standings({ tick, match }: { readonly tick: number; readonly match: Contest | null }): Standing[] {
  if (!match) return [];
  const now = match.end?.tick ?? tick;
  const soleSurvivor = match.end !== null && remaining(match) === 1;
  const scored = match.participants.map((p) => {
    const survivedTicks = (p.eliminatedAt ?? now) - match.startTick;
    const score =
      p.eliminations * ELIMINATION_SCORE +
      Math.floor(survivedTicks / TICK_RATE) * SURVIVAL_SCORE_PER_SECOND +
      (soleSurvivor && p.eliminatedAt === null ? LAST_STANDING_SCORE : 0);
    return { ...p, score };
  });
  type Scored = (typeof scored)[number];
  const isAhead = (a: Scored, b: Scored) => {
    if (a.eliminatedAt === null) return b.eliminatedAt !== null || a.score > b.score;
    return b.eliminatedAt !== null && a.eliminatedAt > b.eliminatedAt;
  };
  return scored.map((own) => ({
    id: own.id,
    eliminations: own.eliminations,
    score: own.score,
    deaths: own.deaths,
    damageDealt: own.damageDealt,
    placement: match.end ? 1 + scored.filter((other) => isAhead(other, own)).length : 0,
  }));
}

/**
 * Notes who took how much HP from a player at `tick`, and credits them with the
 * elimination if `hurt` is dead now.
 */
export function recordHit<M extends Contest>(match: M | null, before: Health, hurt: Health, attackerId: PlayerId | null, tick: number): M | null {
  if (!match) return null;
  const participants = match.participants.map((p) => {
    if (p.id === attackerId) return { ...p, damageDealt: p.damageDealt + before.hp - hurt.hp };
    return p.id === hurt.id ? { ...p, lastHitBy: attackerId, lastHitAt: tick } : p;
  });
  const next = { ...match, participants };
  return hurt.alive ? next : eliminate(next, hurt.id, attackerId, tick);
}

/** A player left after `tick`. They are out from the next tick on, unless they already were or the match is over. */
export function withdraw<M extends Contest>(match: M | null, id: PlayerId, tick: number): M | null {
  return match && !match.end ? eliminate(match, id, null, tick + 1) : match;
}

export function eliminate<M extends Contest>(match: M, victimId: PlayerId, creditedId: PlayerId | null, tick: number): M {
  if (match.participants.some((p) => p.id === victimId && p.eliminatedAt !== null)) return match;
  return {
    ...match,
    participants: match.participants.map((p) => {
      if (p.id === victimId) return { ...p, eliminatedAt: tick, deaths: 1 };
      return p.id === creditedId ? { ...p, eliminations: p.eliminations + 1 } : p;
    }),
  };
}

function remaining(match: Contest): number {
  return match.participants.filter((p) => p.eliminatedAt === null).length;
}

/**
 * Hurts everyone outside the zone, shielded or not. If that finishes a player who
 * was also shot in this tick, the shooter gets the credit: the zone alone didn't do it.
 */
function applyZoneDamage(state: GameState, before: MatchState): GameState {
  let match = before;
  const players = state.players.map((player) => {
    if (!player.alive || !isOutsideZone(match.zone, player)) return player;
    const hurt = loseHp(player, ZONE_DAMAGE_PER_TICK);
    if (!hurt.alive) {
      const shot = match.participants.find((p) => p.id === player.id && p.lastHitAt === state.tick);
      match = eliminate(match, player.id, shot?.lastHitBy ?? null, state.tick);
    }
    return hurt;
  });
  return { ...state, players, match };
}

function collectPickups(state: GameState): GameState {
  const match = state.match!;
  let players = state.players;
  const left: Pickup[] = [];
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

function respawnPickups(state: GameState): GameState {
  const match = state.match!;
  const due = match.respawns.filter(({ at }) => at <= state.tick);
  const respawns = match.respawns.filter(({ at }) => at > state.tick);
  return spawnPickups(state, { ...match, respawns }, due.map(({ kind }) => kind));
}

/** Puts new pickups at random places inside the current zone. */
function spawnPickups(state: GameState, match: MatchState, kinds: readonly PickupKind[]): GameState {
  let { rng } = state;
  const spawned = kinds.map((kind, i): Pickup => {
    const [place, next] = randomPickupPlace(rng, match.zone);
    rng = next;
    return { id: match.nextPickupId + i, kind, ...place };
  });
  return { ...state, rng, match: { ...match, pickups: [...match.pickups, ...spawned], nextPickupId: match.nextPickupId + kinds.length } };
}
