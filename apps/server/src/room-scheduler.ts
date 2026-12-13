import type { RoomCommands } from "./room-commands.js";
import { nextLawDeadline, stateNeedsBot } from "@govnopoly/engine";
import type { GameState } from "@govnopoly/shared";
import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.js";

const RENEW_MS = 5000;
const LEASE_MS = 15000;

export class RoomScheduler {
  private owner = randomUUID();
  private timers = new Map<number, NodeJS.Timeout>();
  private botDue = new Map<number, number>();

  constructor(
    private db: AppDatabase,
    private read: (id: number) => GameState | null,
    private commands: RoomCommands,
    private implement: (id: number, owner: string) => void,
  ) {}

  schedule(state: GameState) {
    const id = state.roomId;
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const now = Date.now();
    if (!stateNeedsBot(state)) this.botDue.delete(id);
    else if (!this.botDue.has(id)) this.botDue.set(id, now + (state.fastMode ? 180 : 1800));
    const deadline = state.turnDeadline ? state.turnDeadline * 1000 : Infinity;
    const due = Math.min(deadline, nextLawDeadline(state), this.botDue.get(id) ?? Infinity);
    const generating = state.pending?.kind === "law_implementing";
    if (!state.started || state.phase === "finished" || (!generating && due === Infinity)) {
      this.db.releaseTimers(this.owner, id);
      return;
    }
    const owned = this.db.claimTimer(id, this.owner, now + LEASE_MS);
    const delay = owned ? Math.max(80, Math.min(Math.ceil(due - now), RENEW_MS)) : RENEW_MS;
    this.timers.set(
      id,
      setTimeout(() => this.tick(id), delay),
    );
    if (owned && generating) this.implement(id, this.owner);
  }

  private tick(id: number) {
    this.timers.delete(id);
    void this.commands
      .run(id, async (state) => {
        const now = Date.now();
        if (this.db.claimTimer(id, this.owner, now + LEASE_MS)) {
          const timeout = state.turnDeadline && state.turnDeadline * 1000 <= now;
          const bot = (this.botDue.get(id) ?? Infinity) <= now;
          const op =
            nextLawDeadline(state) <= now
              ? "gameTimer"
              : timeout
                ? "timeout"
                : bot && stateNeedsBot(state)
                  ? "bot"
                  : null;
          if (op === "bot") this.botDue.delete(id);
          if (op && (await this.commands.apply(state, { op }, { owner: this.owner })) !== state) return;
        }
        this.schedule(state);
      })
      .catch((error) => {
        const latest = this.read(id);
        if (latest) {
          console.warn("Room timer failed", id, error);
          this.schedule(latest);
        }
      });
  }

  close() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.botDue.clear();
    this.db.releaseTimers(this.owner);
  }
}
