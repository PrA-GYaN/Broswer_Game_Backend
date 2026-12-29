/** Weapons and bullets over real sockets (S7): every way into a room, reconnecting, and the bullet messages. */
import {
  Action,
  ARENA_ROOM,
  BULLET_END_MESSAGE,
  BULLET_START_MESSAGE,
  INPUT_MESSAGE,
  PRIVATE_ARENA_ROOM,
  WEAPONS,
  arenaJoinOptions,
  bulletEndMsgSchema,
  bulletStartMsgSchema,
  privateHostOptions,
  privateJoinOptions,
  type BulletEnd,
  type BulletStart,
} from "@pragyan0000/arena-protocol";
import { matchMaker } from "@colyseus/core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { tokenFor } from "./access-helpers.js";
import { input, type TestClient } from "./helpers.js";
import { QUICK, QUICK_BOTS, QUICK_PRIVATE, answerPings, matchServer, seenBy, untilPhase } from "./match-server.js";

const server = matchServer(2574, []);
beforeAll(server.start);
afterEach(server.cleanup);
afterAll(server.stop);

async function enter(join: () => Promise<TestClient>): Promise<TestClient> {
  server.sdk.auth.token = await tokenFor();
  const client = await join();
  answerPings(client);
  await client.waitForInitialState();
  return client;
}
function bulletsSeenBy(client: TestClient) {
  const seen = { starts: [] as BulletStart[], ends: [] as BulletEnd[] };
  client.onMessage(BULLET_START_MESSAGE, (message: unknown) => seen.starts.push(...bulletStartMsgSchema.parse(message)));
  client.onMessage(BULLET_END_MESSAGE, (message: unknown) => seen.ends.push(...bulletEndMsgSchema.parse(message)));
  return seen;
}
const weaponOf = (client: TestClient) => seenBy(client).players[client.sessionId]?.weapon;

describe("choosing a weapon (R80-01-00, R80-02-00)", () => {
  it.each(WEAPONS)("%s: in a public room, as host and as guest of a private one, and still after reconnecting", async (weapon) => {
    const open = await enter(() => server.sdk.joinOrCreate(QUICK, arenaJoinOptions("ffa", weapon)));
    const host = await enter(() => server.sdk.create(QUICK_PRIVATE, privateHostOptions(false, "ffa", weapon)));
    const guest = await enter(() => server.sdk.joinById(host.roomId, privateJoinOptions(seenBy(host).roomCode, weapon)));
    for (const client of [open, host, guest]) await expect.poll(() => weaponOf(client)).toBe(weapon);

    await untilPhase(guest, "playing");
    server.cutConnection(guest);
    await expect.poll(() => server.roomOf(host).clients.length).toBe(1);
    const back: TestClient = await server.sdk.reconnect(guest.reconnectionToken);
    answerPings(back);
    await back.waitForInitialState();
    expect(back.sessionId).toBe(guest.sessionId);
    expect(weaponOf(back)).toBe(weapon);
  });

  it("refuses an unknown one with every kind of options, and creates no room for it", async () => {
    server.sdk.auth.token = await tokenFor();
    const weapon = "railgun";
    await expect(server.sdk.joinOrCreate(ARENA_ROOM, { ...arenaJoinOptions(), weapon })).rejects.toMatchObject({ code: 400 });
    await expect(server.sdk.create(PRIVATE_ARENA_ROOM, { ...privateHostOptions(true), weapon })).rejects.toMatchObject({ code: 400 });
    expect(await matchMaker.query({})).toHaveLength(0);
    const host = await enter(() => server.sdk.create(QUICK_PRIVATE, privateHostOptions(false)));
    await expect(server.sdk.joinById(host.roomId, { ...privateJoinOptions(seenBy(host).roomCode), weapon })).rejects.toMatchObject({ code: 400 });
    expect(weaponOf(host)).toBe("laser"); // left out
  });

  it("puts players with different weapons in the same room", async () => {
    const a = await enter(() => server.sdk.joinOrCreate(QUICK, arenaJoinOptions("ffa", "sniper")));
    const b = await enter(() => server.sdk.joinOrCreate(QUICK, arenaJoinOptions("ffa", "smg")));
    expect(b.roomId).toBe(a.roomId);
  });
});

describe("bullets (R80-09-00, R85-09-00)", () => {
  it("reach every client as start and end, and once more a client that comes back while they fly", { timeout: 20_000 }, async () => {
    const a = await enter(() => server.sdk.joinOrCreate(QUICK, arenaJoinOptions("ffa", "sniper")));
    const b = await enter(() => server.sdk.joinOrCreate(QUICK, arenaJoinOptions("ffa", "laser")));
    const [seenByA, seenByB] = [bulletsSeenBy(a), bulletsSeenBy(b)];
    await untilPhase(a, "playing");
    const me = seenBy(a).players[a.sessionId]!;
    const [aim, reach] = me.x < 800 ? [0, 1600 - me.x] : [Math.PI, me.x];
    expect(reach).toBeGreaterThanOrEqual(800); // so it flies for its whole range: 12 ticks
    a.send(INPUT_MESSAGE, input(1, 0, { aim, actions: Action.FIRE }));
    await expect.poll(() => [seenByA.ends.length, seenByB.ends.length]).toEqual([1, 1]);
    expect(seenByB).toEqual(seenByA);
    expect(seenByA.starts).toMatchObject([{ id: 1, shooterId: a.sessionId, weapon: "sniper" }]);

    server.cutConnection(b);
    const room = server.roomOf(a);
    await expect.poll(() => room.clients.length).toBe(1);
    await expect.poll(() => seenBy(a).players[a.sessionId]!.fireReadyAt - seenBy(a).serverTick, { timeout: 5_000 }).toBeLessThanOrEqual(0);
    a.send(INPUT_MESSAGE, input(2, 0, { aim, actions: Action.FIRE }));
    await expect.poll(() => seenByA.starts.length, { interval: 5 }).toBe(2);
    const back: TestClient = await server.sdk.reconnect(b.reconnectionToken);
    const seenAgain = bulletsSeenBy(back);
    await expect.poll(() => seenAgain.ends.length).toBe(1);
    expect(seenAgain).toEqual({ starts: [seenByA.starts[1]], ends: [seenByA.ends[1]] });
  });

  it("fly in a match of one human and bots with all five weapons", { timeout: 40_000 }, async () => {
    const a = await enter(() => server.sdk.joinOrCreate(QUICK_BOTS, arenaJoinOptions("ffa", "shotgun")));
    const seen = bulletsSeenBy(a);
    await untilPhase(a, "playing");
    expect(Object.values(seenBy(a).players).map((p) => p.weapon).sort()).toEqual([...WEAPONS, "shotgun"].sort());
    a.send(INPUT_MESSAGE, input(1, 0, { actions: Action.FIRE }));
    await expect.poll(() => seen.starts.filter((b) => b.shooterId === a.sessionId).length).toBe(8);
    await expect.poll(() => new Set(seen.starts.filter((b) => b.shooterId !== a.sessionId).map((b) => b.weapon)).size, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  });
});
