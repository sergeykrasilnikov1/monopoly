import { createHash } from "node:crypto";
import type { GameState } from "@govnopoly/shared";
import { GameError, recordedTransition, type Transition } from "@govnopoly/engine";
import type { AppDatabase } from "./db.js";

export interface CommandKey {
  userId: number;
  id: string;
  fingerprint: string;
}

export function commandKey(userId: number, id: string | undefined, payload: unknown): CommandKey | undefined {
  if (!id) return;
  const canonical = JSON.stringify(payload, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value,
  );
  return { userId, id, fingerprint: createHash("sha256").update(canonical).digest("hex") };
}

interface Options {
  key?: CommandKey;
  owner?: string;
  draftId?: string;
  left?: number;
}

// The queue protects a single process. SQLite still fences other servers and expired timer leases.
export class RoomCommands {
  private tails = new Map<number, Promise<void>>();
  constructor(
    private db: AppDatabase,
    private read: (id: number) => GameState | null,
    private publish: (before: GameState, state: GameState, left?: number) => void,
  ) {}

  run<T>(id: number, work: (state: GameState) => T | Promise<T>): Promise<T> {
    const result = (this.tails.get(id) ?? Promise.resolve()).then(() => {
      const state = this.read(id);
      if (!state) throw new GameError("Комната не найдена.");
      return work(state);
    });
    const done = () => {
      if (this.tails.get(id) === tail) this.tails.delete(id);
    };
    const tail = result.then(done, done);
    this.tails.set(id, tail);
    return result;
  }

  // Called inside run(). A no-op join or an obsolete timer never publishes a new version.
  async apply(before: GameState, job: Transition, options: Options = {}) {
    const outcome = await recordedTransition(before, job);
    if (!outcome || outcome.state.version === before.version) return before;
    const { state, record } = outcome;
    if (!this.read(before.roomId)) throw new GameError("Комната закрыта.");
    if (!this.db.commitTransition(before, state, record, options)) return this.read(before.roomId)!;
    this.publish(before, state, options.left);
    return state;
  }
}
