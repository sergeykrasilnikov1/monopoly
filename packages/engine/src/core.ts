import { nowMs, emit } from "./context.js";
import { type BoardTile, type GameAction, type GameState, type PlayerState } from "@govnopoly/shared";
import { requireCond, type Rng } from "./errors.js";
import { type EngineCallbacks } from "./laws/hooks.js";

import { addNote, emitFx } from "./events.js";
export { addNote, emitFx } from "./events.js";

export function nowSec(): number {
  return nowMs() / 1000;
}

export function resetDeadline(state: GameState): void {
  if (state.turnTimeout > 0 && state.started && state.phase !== "finished") {
    state.turnDeadline = nowSec() + state.turnTimeout;
  } else {
    state.turnDeadline = null;
  }
}

export function getLivingPlayers(state: GameState): PlayerState[] {
  return state.players.filter((p) => !p.lost);
}

export function getPlayerByColor(state: GameState, color: number): PlayerState | undefined {
  return state.players.find((p) => p.color === color);
}

export function getPlayerById(state: GameState, userId: number): PlayerState | undefined {
  return state.players.find((p) => p.id === userId);
}

export function hasModifier(state: GameState, modId: string): boolean {
  return state.modifiers.some((m) => m.id === modId && m.rounds > 0);
}

export function addModifier(state: GameState, modId: string, title: string, rounds: number): void {
  const existing = state.modifiers.find((m) => m.id === modId);
  if (existing) existing.rounds = Math.max(existing.rounds, rounds);
  else state.modifiers.push({ id: modId, title, rounds });
}

export function chargePlayer(state: GameState, player: PlayerState, cost: number): void {
  const amt = Math.round(cost);
  if (!state.rules.allowNegativeCash) {
    requireCond(player.cash >= amt, "Недостаточно денег.");
  }
  player.cash -= amt;
  if (amt !== 0) {
    emitFx(state, "cash_delta", { color: player.color, delta: -amt });
  }
}

export function payPlayer(state: GameState, player: PlayerState, amount: number): void {
  const amt = Math.round(amount);
  player.cash += amt;
  if (amt !== 0) {
    emitFx(state, "cash_delta", { color: player.color, delta: amt });
  }
}

export function releaseTile(tile: BoardTile): void {
  tile.owner = null;
  tile.stars = 0;
  tile.monopoly = false;
  tile.pawnRounds = 0;
}

export function recordRoll(state: GameState, playerId: number, dice: number[], path: number[]): void {
  emit({ type: "DICE_ROLLED", playerId, dice: [...dice] });
  state.dice = dice;
  state.rollId = state.version + 1;
  state.rollAt = nowSec();
  state.rollPlayerId = playerId;
  state.rollPath = path;
}

export function finishIfNoHumans(state: GameState): boolean {
  const hasBots = state.players.some((p) => p.isBot);
  if (!hasBots || !state.started || state.phase === "finished") return false;
  const livingHumans = state.players.filter((p) => !p.lost && !p.isBot);
  if (livingHumans.length > 0) return false;

  const living = getLivingPlayers(state);
  let winner: PlayerState | null = null;
  for (const p of living) {
    if (!winner || p.cash + p.assets > winner.cash + winner.assets) winner = p;
  }
  if (!state.finalPlayers) state.finalPlayers = structuredClone(state.players);
  state.phase = "finished";
  state.winner = winner ? winner.displayName : "Ничья";
  state.pending = null;
  state.trade = null;
  state.turnDeadline = null;
  addNote(
    state,
    winner
      ? `В партии не осталось активных игроков. Побеждает ${state.winner}.`
      : "В партии не осталось активных игроков. Партия завершена.",
  );
  state.players = state.players.filter((p) => !p.isBot);
  return true;
}


export interface ActionContext {
  state: GameState;
  action: GameAction;
  me: PlayerState;
  rng: Rng;
  callbacks: EngineCallbacks;
}
