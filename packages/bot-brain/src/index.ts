/**
 * bot-brain: pure bot decision logic, (state, botId) -> InputMsg (SRS §6, §8.2).
 * Sprint 0 skeleton; real decisions arrive in Sprint 3 (M3).
 */
import { PROTOCOL_VERSION } from "@pragyan0000/arena-protocol";

export interface BotInput {
  protocolVersion: number;
  botId: string;
}

export function decide(_state: unknown, botId: string): BotInput {
  return { protocolVersion: PROTOCOL_VERSION, botId };
}
