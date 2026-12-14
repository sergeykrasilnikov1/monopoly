import { AsyncLocalStorage } from "node:async_hooks";
import { randomInt } from "node:crypto";
import type { GameEvent } from "@govnopoly/shared";

export interface EngineTrace {
  atMs: number;
  draws: number[];
}

interface EngineContext extends EngineTrace {
  events: GameEvent[];
  replay?: number[];
}

const scope = new AsyncLocalStorage<EngineContext>();
export const nowMs = () => scope.getStore()?.atMs ?? Date.now();

export function randomUnit() {
  const ctx = scope.getStore();
  if (!ctx) return Math.random();
  const value = ctx.replay ? ctx.replay[ctx.draws.length] : randomInt(2 ** 32);
  if (value === undefined || ctx.draws.length >= 65536) throw new Error("Неверная последовательность случайных чисел.");
  ctx.draws.push(value);
  return value / 2 ** 32;
}

export function emit(event: GameEvent) {
  scope.getStore()?.events.push(event);
}

export function eventCheckpoint() {
  const events = scope.getStore()?.events;
  const length = events?.length ?? 0;
  return () => {
    if (events) events.length = length;
  };
}

// The synchronous engine and its disposable worker use the same clock and random tape.
export function runWithContext<T>(atMs: number, replay: number[] | undefined, run: () => T) {
  const context: EngineContext = { atMs, replay, events: [], draws: [] };
  const result = scope.run(context, run);
  if (replay && context.draws.length !== replay.length) throw new Error("Неверное число случайных операций.");
  return { result, events: context.events, draws: context.draws };
}
