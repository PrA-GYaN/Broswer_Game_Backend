/**
 * Sprint 0 hello-world room. Proves the transport, matchmaking (through the
 * Redis driver) and message validation work end to end. No game logic.
 */
import { validate, type Client } from "@colyseus/core";
import { helloMessageSchema } from "@pragyan0000/arena-protocol";
import { ArenaRoom } from "./ArenaRoom.js";

export interface HelloReply {
  reply: string;
  machineId: string | null;
  region: string | null;
}

export class HelloRoom extends ArenaRoom {
  override maxClients = 8;

  override onJoin(client: Client): void {
    this.guard(client);
  }

  override messages = {
    hello: validate(helloMessageSchema, (client: Client, message) => {
      const reply: HelloReply = {
        reply: `hello, ${message.greeting}`,
        machineId: process.env.FLY_MACHINE_ID ?? null,
        region: process.env.FLY_REGION ?? null,
      };
      client.send("hello", reply);
    }),
  };
}
