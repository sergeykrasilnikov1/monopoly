import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicGameState } from "@govnopoly/shared";
import { AnimationDirector, throwDuration, type AnimationFrame } from "./animationDirector";
import { api } from "./api";

const start = {
  roomId: 1,
  version: 1,
  turn: 0,
  phase: "roll",
  log: [],
  players: [],
  fastMode: false,
} as unknown as PublicGameState;
const roll: PublicGameState = {
  ...start,
  version: 2,
  eventBaseVersion: 1,
  turn: 1,
  rollPath: [39, 0, 1],
  log: [{ id: 1, text: "На клетке", kind: "system", ts: 100 }],
  events: [
    { type: "DICE_ROLLED", dice: [1, 1], playerId: 7 },
    { type: "PLAYER_MOVED", path: [39, 0, 1], playerId: 7 },
    { type: "PASSED_START", playerId: 7, bonus: 100 },
    { type: "TURN_ENDED", color: 0, nextColor: 1 },
  ],
};
const chat = { ...roll, version: 3, eventBaseVersion: 2, events: [] };

function setup() {
  vi.useFakeTimers();
  const frames: AnimationFrame[] = [];
  const effects = vi.fn();
  const dice = vi.fn();
  const director = new AnimationDirector((frame) => frames.push(frame), effects, dice);
  director.receive(start, true);
  return { director, effects, dice, current: () => frames.at(-1)! };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Room animation timeline", () => {
  it("hides the log until landing and defers the next version without replaying dice", () => {
    const { director, current, effects, dice } = setup();
    director.receive(roll);
    director.receive(roll);
    director.receive(chat);
    expect(current().busy).toBe(true);
    expect(current().state.log).toHaveLength(0);
    expect(current().state.turn).toBe(0);
    vi.advanceTimersByTime(throwDuration(2));
    expect(current().positions[7]).toBe(0);
    vi.advanceTimersByTime(125);
    expect(current().positions[7]).toBe(1);
    expect(effects).not.toHaveBeenCalled();
    vi.advanceTimersByTime(125);
    expect(effects).toHaveBeenCalledWith(start, roll, true);
    expect(current().state.turn).toBe(0);
    vi.runAllTimers();
    expect(current().busy).toBe(false);
    expect(current().state).toBe(chat);
    expect(dice).toHaveBeenCalledTimes(1);
  });
  it.each(["skip", "reconnect", "reduced", "gap", "fast", "backlog"])("cancels stale frames on %s", (reason) => {
    const { director, current, effects } = setup();
    director.receive(roll);
    director.receive(roll);
    director.receive(chat);
    let version = 3;
    if (reason === "skip") director.skip();
    if (reason === "reduced") director.setEnabled(false);
    if (reason === "reconnect") director.receive(chat, true);
    if (reason === "gap") director.receive({ ...chat, version: ++version, eventBaseVersion: 1 });
    if (reason === "fast") director.receive({ ...chat, eventBaseVersion: version, version: ++version, fastMode: true });
    if (reason === "backlog")
      for (let i = 0; i < 4; i++) director.receive({ ...chat, eventBaseVersion: version, version: ++version });
    expect(current().state.version).toBe(version);
    expect(current().busy).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(effects).not.toHaveBeenCalledWith(start, roll, true);
  });
});

it("reuses the command id after a lost response, but never retries a domain error", async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce(Response.json({ state: chat }))
    .mockResolvedValueOnce(Response.json({ error: "устарело" }, { status: 409 }));
  vi.stubGlobal("fetch", request);
  await api.sendAction(1, { action: "buy_company" }, 0, 1);
  await expect(api.submitLaw(1, "draft", 1)).rejects.toThrow("устарело");
  expect(request).toHaveBeenCalledTimes(3);
  const keys = request.mock.calls.map(([, init]) => JSON.parse(init.body).commandId);
  expect(keys[0]).toMatch(/^[a-f0-9]{32}$/);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[0]);
});
