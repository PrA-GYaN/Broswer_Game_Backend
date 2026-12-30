/**
 * bot-brain: what a bot does next (SRS §8.2, BOT-01 to BOT-04, ADR-009).
 *
 *   const [input, next] = decide(state, memory);
 *
 * Pure: the same state and memory always give the same input. What a bot has to
 * remember between ticks (what it saw, its random numbers, its seq) is in the
 * BotMemory it gets and returns. The game server sends the input down the same
 * path as a human's, so nothing here can break a rule of the game: it only asks.
 */
export { BOT_DIFFICULTIES, DEFAULT_BOT_DIFFICULTY, type BotDifficulty, type BotDifficultyName } from "./difficulty.js";
export { createBotMemory, type BotMemory } from "./memory.js";
export { decide } from "./decide.js";
export { BOT_NAMES } from "./names.js";
export { TACTICS, type Tactics } from "./weapons.js";
// The 3D mode (Sprint 8).
export { createBotMemory3d, decide3d, type BotMemory3d } from "./decide3d.js";
export { NavMap, type Link, type NavData } from "./nav.js";
export { TACTICS_3D, type Tactics3d } from "./weapons.js";
