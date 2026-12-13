import { createHash } from "node:crypto";
import type { GameState } from "@govnopoly/shared";
import type { EngineTrace } from "./context.js";
import { requireCond } from "./errors.js";
import { evaluate, type Transition } from "./laws/isolated.js";

type TimerJob = Extract<Transition, { op: "bot" | "timeout" | "gameTimer" }>;
export interface ReplayEntry extends EngineTrace {
  format: 1;
  base: number;
  version: number;
  job: Transition;
  hash: string;
  checkpoint?: GameState;
}

function hash(state: GameState) {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

export async function recordedTransition(before: GameState, operation: Transition, trace?: EngineTrace) {
  const atMs = trace?.atMs ?? Date.now();
  // A law's storage can change during activation. Preserve the original command.
  const job = structuredClone(operation);
  const { events: _, eventBaseVersion: __, ...input } = before;
  const { result: state, events, draws } = await evaluate({ ...input, fx: [] }, job, atMs, trace?.draws);
  if (!state) return null;
  state.events = events;
  state.eventBaseVersion = before.version;
  const record: ReplayEntry = {
    format: 1,
    base: before.version,
    version: state.version,
    atMs,
    draws,
    job: operation,
    hash: hash(state),
  };
  // Wall-clock sandbox failures cannot be reproduced reliably on another machine.
  if (state.lawFault && state.lawFault.version !== before.lawFault?.version) record.checkpoint = state;
  return { state, record };
}

export async function replayStep(before: GameState, entry: ReplayEntry): Promise<GameState> {
  requireCond(entry.format === 1 && entry.base === before.version, "Разрыв истории партии.");
  const state = entry.checkpoint ?? (await recordedTransition(before, entry.job, entry))?.state;
  requireCond(
    state && state.version === entry.version && hash(state) === entry.hash,
    "Расхождение повтора на версии " + entry.version,
  );
  return state;
}

export function transition(state: GameState, job: TimerJob): Promise<GameState | null>;
export function transition(state: GameState, job: Exclude<Transition, TimerJob>): Promise<GameState>;
export async function transition(state: GameState, job: Transition): Promise<GameState | null> {
  return (await recordedTransition(state, job))?.state ?? null;
}
