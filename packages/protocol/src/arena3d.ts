/**
 * The 3D mode, `fps` (PRO-08, S8-T08). It has rooms of its own, with this input and this
 * state; joining, private rooms, phases, scores and the summary work as in Classic.
 *
 *   client.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(FPS_MODE, "smg"))
 *
 * x and z lie on the ground and y points up. A position is the middle of a player's feet.
 * The rules, the numbers and the map (ARENA_3D) are in game-core.
 */
import { schema, t, type SchemaType } from "@colyseus/schema";
import { z } from "zod";
import { ARENA_ROOM, CORE_MODE, PRIVATE_ARENA_ROOM, gameModeSchema, type GameMode } from "./arenaJoin.js";
import { MATCH_PHASES, PICKUP_KINDS, ScoreState, scoreStateSchema, type MatchPhase, type PickupKind } from "./arenaState.js";
import { Action, UINT32_MAX, uint32 } from "./inputMsg.js";
import { roomCodeSchema } from "./roomCode.js";
import { weaponSchema } from "./weapon.js";

export const FPS_MODE = "fps";
/** The mode to offer first: what somebody plays who doesn't choose (decided 2026-12-29). Classic stays CORE_MODE. */
export const DEFAULT_MODE: GameMode = FPS_MODE;

export const ARENA_3D_ROOM = "arena-3d";
export const PRIVATE_ARENA_3D_ROOM = "arena-3d-private";

/** The rooms that play a mode: `public` for joinOrCreate, `private` for create. */
export function roomsOf(mode: GameMode): { readonly public: string; readonly private: string } {
  return fpsModeSchema.safeParse(mode).success ? { public: ARENA_3D_ROOM, private: PRIVATE_ARENA_3D_ROOM } : { public: ARENA_ROOM, private: PRIVATE_ARENA_ROOM };
}
/** The mode a room of this name plays. */
export function modeOfRoom(roomName: string): GameMode {
  return roomName === ARENA_3D_ROOM || roomName === PRIVATE_ARENA_3D_ROOM ? FPS_MODE : CORE_MODE;
}

/** The modes these rooms play. Those that start with `fps-e2e-` are the same game: tests use them to keep to rooms of their own. */
export const fpsModeSchema = gameModeSchema.regex(new RegExp(`^${FPS_MODE}(?:-e2e-.+)?$`), "This game mode does not exist.");

/** There is no laser in 3D: joining with one is refused. */
export const gunSchema = weaponSchema.exclude(["laser"]);
export type Gun = z.infer<typeof gunSchema>;
/** For a join that names no weapon. */
export const DEFAULT_GUN: Gun = "pistol";

const gun = gunSchema.optional();
export const arena3dJoinOptionsSchema = z.strictObject({ protocolVersion: z.number().int(), mode: fpsModeSchema, weapon: gun });
export const private3dHostOptionsSchema = z.strictObject({ protocolVersion: z.number().int(), mode: fpsModeSchema, bots: z.boolean(), weapon: gun });
export const private3dJoinOptionsSchema = z.strictObject({ protocolVersion: z.number().int(), code: roomCodeSchema, weapon: gun });

/** Bits of Input3dMsg.actions. FIRE and RELOAD are Classic's; there is no dash and no shield. */
export const Action3d = { FIRE: Action.FIRE, RELOAD: Action.RELOAD, JUMP: 16 } as const;
export const ALL_ACTIONS_3D = Action3d.FIRE | Action3d.RELOAD | Action3d.JUMP;
/** The steepest aim up or down, in radians. The same as game-core's MAX_PITCH. */
export const MAX_AIM_PITCH = 1.55;

/** What a client of a 3D room sends once per tick, as INPUT_MESSAGE. Strict: anything else is a kick. */
export const input3dMsgSchema = z.strictObject({
  /** +1 per client tick. */
  seq: uint32(),
  /** Direction on the ground in the map's axes, not relative to the view. Longer than 1 isn't faster. */
  move: z.strictObject({ x: z.number().min(-1).max(1), z: z.number().min(-1).max(1) }),
  /** Left-right aim in radians: 0 is +x, and it grows towards +z. */
  yaw: z.number().min(-Math.PI).max(Math.PI),
  /** Up-down aim in radians: 0 is level, and up is positive. */
  pitch: z.number().min(-MAX_AIM_PITCH).max(MAX_AIM_PITCH),
  actions: z
    .number()
    .int()
    .min(0)
    .max(ALL_ACTIONS_3D)
    .refine((bits) => (bits & ~ALL_ACTIONS_3D) === 0, "has an action that the 3D mode doesn't have"),
});
export type Input3dMsg = z.infer<typeof input3dMsgSchema>;

const finite = () => z.number().refine(Number.isFinite, "must be finite");
const place = { x: finite(), y: finite(), z: finite() };

/**
 * A new bullet, in the BULLET_START_MESSAGE of a 3D room. At serverTick `n` it is at
 * `bulletAt3d(weapon, start, start, n - tick + headStart)` (game-core), until its end arrives.
 * After a reconnection the bullets in flight come once more, with the same ids, from where they are then.
 */
export const bulletStart3dSchema = z.strictObject({
  id: uint32(),
  shooterId: z.string(),
  weapon: gunSchema,
  ...place,
  /** Units it flies in the first tick from there, spread included. */
  vx: finite(),
  vy: finite(),
  vz: finite(),
  tick: uint32(),
  headStart: z.number().int().min(0).max(3),
});
export type BulletStart3d = z.infer<typeof bulletStart3dSchema>;
export const bulletStart3dMsgSchema = z.array(bulletStart3dSchema).min(1);

export const bulletEnd3dSchema = z.strictObject({
  id: uint32(),
  tick: uint32(),
  /** `wall`: anything solid, the floor too. */
  reason: z.enum(["hit", "wall", "range", "match_end"]),
  ...place,
  targetId: z.string().nullable(),
});
export type BulletEnd3d = z.infer<typeof bulletEnd3dSchema>;
export const bulletEnd3dMsgSchema = z.array(bulletEnd3dSchema).min(1);

export const Player3dState = schema(
  {
    name: t.string().default(""),
    bot: t.boolean().default(false),
    x: t.float64().default(0),
    y: t.float64().default(0),
    z: t.float64().default(0),
    /** What the last tick moved them by along the ground, and their speed up or down. */
    vx: t.float64().default(0),
    vy: t.float64().default(0),
    vz: t.float64().default(0),
    yaw: t.float64().default(0),
    pitch: t.float64().default(0),
    grounded: t.boolean().default(false),
    lastProcessedSeq: t.uint32().default(0),
    hp: t.uint16().default(0),
    alive: t.boolean().default(false),
    fireReadyAt: t.uint32().default(0),
    weapon: t.string<Gun>().default(DEFAULT_GUN),
    ammo: t.uint8().default(0),
    reloadUntil: t.uint32().default(0),
    recoil: t.float64().default(0),
  },
  "Player3dState",
);
export type Player3dState = SchemaType<typeof Player3dState>;

/** The safe zone: a circle on the ground, and everything above it. */
export const Zone3dState = schema(
  { x: t.float64().default(0), z: t.float64().default(0), radius: t.float64().default(0), nextRadius: t.float64().default(0), shrinksAt: t.uint32().default(0) },
  "Zone3dState",
);
export type Zone3dState = SchemaType<typeof Zone3dState>;

/** `cooldown_reset` fills the magazine in 3D. */
export const Pickup3dState = schema({ kind: t.string<PickupKind>().default("health"), x: t.float64().default(0), y: t.float64().default(0), z: t.float64().default(0) }, "Pickup3dState");
export type Pickup3dState = SchemaType<typeof Pickup3dState>;

/** The fields mean the same as in ArenaState. */
export const Arena3dState = schema(
  {
    serverTick: t.uint32().default(0),
    mode: t.string().default(""),
    players: t.map(Player3dState),
    phase: t.string<MatchPhase>().default("waiting"),
    phaseEndsAt: t.uint32().default(0),
    matchId: t.string().default(""),
    mapId: t.string().default(""),
    botsEnabled: t.boolean().default(true),
    roomCode: t.string().default(""),
    zone: t.ref(Zone3dState),
    pickups: t.map(Pickup3dState),
    scores: t.map(ScoreState),
  },
  "Arena3dState",
);
export type Arena3dState = SchemaType<typeof Arena3dState>;

const uint = (max: number) => z.number().int().min(0).max(max);

export const player3dStateSchema = z.strictObject({
  name: z.string(),
  bot: z.boolean(),
  ...place,
  vx: finite(),
  vy: finite(),
  vz: finite(),
  yaw: z.number().min(-Math.PI).max(Math.PI),
  pitch: z.number().min(-MAX_AIM_PITCH).max(MAX_AIM_PITCH),
  grounded: z.boolean(),
  lastProcessedSeq: uint(UINT32_MAX),
  hp: uint(0xffff),
  alive: z.boolean(),
  fireReadyAt: uint(UINT32_MAX),
  weapon: gunSchema,
  ammo: uint(0xff),
  reloadUntil: uint(UINT32_MAX),
  recoil: finite().min(0),
});
export type Player3dStateSnapshot = z.infer<typeof player3dStateSchema>;

export const arena3dStateSchema = z.strictObject({
  serverTick: uint(UINT32_MAX),
  mode: z.string(),
  players: z.record(z.string(), player3dStateSchema),
  phase: z.enum(MATCH_PHASES),
  phaseEndsAt: uint(UINT32_MAX),
  matchId: z.union([z.literal(""), z.uuidv7()]),
  mapId: z.string(),
  botsEnabled: z.boolean(),
  roomCode: z.union([z.literal(""), roomCodeSchema]),
  zone: z.strictObject({ x: finite(), z: finite(), radius: finite().min(0), nextRadius: finite().min(0), shrinksAt: uint(UINT32_MAX) }),
  pickups: z.record(z.string(), z.strictObject({ kind: z.enum(PICKUP_KINDS), ...place })),
  scores: z.record(z.string(), scoreStateSchema),
});
export type Arena3dStateSnapshot = z.infer<typeof arena3dStateSchema>;
