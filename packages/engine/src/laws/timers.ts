import { nowMs } from "../context.js";
import type { GameState, LawMemory } from "@govnopoly/shared";
import { buildLawContext } from "./hooks.js";
import { nextLawDeadline, settleGame } from "./games.js";
import { buildCallbacks } from "../turns.js";
import { defaultRng } from "../errors.js";
import { finalizeMutation } from "../rooms.js";

export function expireGames(input: GameState): GameState | null {
  if (!input.started || input.phase === "finished" || nextLawDeadline(input) > nowMs()) return null;
  const state = structuredClone(input);
  state.fx = [];
  const callbacks = buildCallbacks(defaultRng);
  for (const law of state.laws) {
    const game = law.spec?.game;
    const m: LawMemory = law.storage;
    if (!game || !m.deadline || m.closed) continue;
    const holder = state.players.find((p) => p.color === m.holder);
    const ctx = buildLawContext(state, law, holder ?? null, callbacks);
    if (ctx.now >= m.deadline) settleGame(ctx, game);
    else if (game.type === "bomb" && holder && (holder.isBot || holder.lost) && ctx.now >= (m.passAt ?? 0) + 1300) {
      const target = ctx.living.find((p) => p.color !== holder.color);
      if (target) m.holder = target.color;
      m.passAt = ctx.now + 1200;
    }
  }
  return finalizeMutation(state, true, defaultRng);
}
