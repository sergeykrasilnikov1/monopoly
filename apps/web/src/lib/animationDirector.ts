import type { PublicGameState as State } from "@govnopoly/shared";

export const throwDuration = (count: number) => 940 + Math.min(count - 1, 5) * 48;
export interface AnimationFrame {
  state: State;
  start: number;
  positions: Record<number, number>;
  showSingle: boolean;
  busy: boolean;
}
interface Batch {
  before: State;
  after: State;
}
const still = (state: State): AnimationFrame => ({ state, start: 0, positions: {}, showSingle: false, busy: false });

// Network state advances immediately. Only the presentation waits for the dice and pawns.
export class AnimationDirector {
  private timer?: ReturnType<typeof setTimeout>;
  private queue: Batch[] = [];
  private latest?: State;
  private enabled = true;
  constructor(
    private render: (frame: AnimationFrame) => void,
    private effects: (before: State, after: State, animate: boolean) => void,
    private dice: () => void,
  ) {}

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled && this.timer !== undefined) this.skip();
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.queue.length = 0;
    this.latest = undefined;
  }

  skip() {
    const state = this.latest;
    this.clear();
    this.latest = state;
    if (state) this.render(still(state));
  }

  receive(after: State, snapshot = false) {
    const before = this.latest;
    if (
      before?.roomId === after.roomId &&
      (after.version < before.version || (!snapshot && after.version === before.version))
    )
      return;
    this.latest = after;
    if (snapshot || !before || before.roomId !== after.roomId || after.eventBaseVersion !== before.version) {
      this.skip();
      return;
    }
    const urgent = after.turnDeadline && after.turnDeadline - after.serverTime < 3;
    if (!this.enabled || after.fastMode || urgent || this.queue.length >= 4) {
      this.skip();
      this.effects(before, after, false);
      return;
    }
    this.queue.push({ before, after });
    if (this.timer === undefined) this.next();
  }

  private next() {
    const batch = this.queue.shift();
    if (!batch) return;
    const steps = this.play(batch);
    const advance = () => {
      const step = steps.next();
      if (step.done) {
        this.timer = undefined;
        this.next();
      } else this.timer = setTimeout(advance, step.value);
    };
    advance();
  }

  private *play({ before, after }: Batch) {
    let frame = { ...still(before), busy: true };
    let animated = false;
    let movementBudget = 1400;
    for (const event of after.events ?? []) {
      if (event.type === "DICE_ROLLED") {
        animated = true;
        const single = before.phase === "order" && event.dice.length === 1;
        frame = {
          ...frame,
          start: performance.now(),
          showSingle: single,
          state: { ...frame.state, dice: event.dice, rollPath: after.rollPath, rollPlayerId: event.playerId },
        };
        this.dice();
        this.render(frame);
        yield throwDuration(event.dice.length);
        frame = { ...frame, start: 0 };
        this.render(frame);
        if (single) yield 250;
      }
      if (event.type === "PLAYER_MOVED" && movementBudget > 0) {
        animated = true;
        const { path, playerId } = event;
        // Long custom-law moves still finish within a small number of frames.
        const stride = Math.max(1, Math.ceil((path.length - 1) / 20));
        for (let index = 1; index < path.length && movementBudget > 0; index += stride) {
          const pos = path[Math.min(index + stride - 1, path.length - 1)];
          frame = { ...frame, positions: { ...frame.positions, [playerId]: pos } };
          this.render(frame);
          const delay = Math.min(movementBudget, 125, (1400 * stride) / path.length);
          movementBudget -= delay;
          yield delay;
        }
      }
    }
    this.effects(before, after, true);
    if (animated && before.turn !== after.turn && after.phase !== "finished" && after.phase !== "order") {
      this.render({ ...still({ ...frame.state, players: after.players, board: after.board }), busy: true });
      yield 180;
    }
    this.render(still(after));
  }
}
