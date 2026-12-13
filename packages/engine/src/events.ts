import { nowMs, emit } from "./context.js";
import type { FXEvent, GameState } from "@govnopoly/shared";

// Events belong to the draft. Only a committed transition is broadcast.
export function addNote(
  state: GameState,
  text: string,
  kind: "system" | "chat" | "law" | "event" = "system",
  author?: { name: string; color: number },
): void {
  state.log.push({
    id: (state.log.at(-1)?.id ?? 0) + 1,
    text,
    kind,
    authorName: author?.name,
    authorColor: author?.color,
    ts: nowMs(),
  });
  if (state.log.length > 60) {
    state.log = state.log.slice(-60);
  }
}

export function emitFx(state: GameState, type: FXEvent["type"], payload: Record<string, unknown> = {}): void {
  const effect = {
    id: `fx_${state.version}_${state.fx.length}`,
    type,
    payload,
  };
  state.fx.push(effect);
  emit({ type: "EFFECT", effect });
}
