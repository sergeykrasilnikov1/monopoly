import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, it, expect, vi } from "vitest";
import { createRoomState, joinRoom, recordedTransition, replayStep, transition } from "@govnopoly/engine";
import type { GameState, LawRecord } from "@govnopoly/shared";
import { AppDatabase } from "./db.js";
import { RoomHub } from "./hub.js";

const custom: LawRecord = {
  id: "code",
  title: "Код",
  summary: "",
  prompt: "",
  drawback: "",
  estimatedSeconds: 1,
  rounds: 3,
  code: `return {
    onActivate(ctx) { ctx.storage.data = [Date.now(), new Date().getTime(), ctx.now, Math.random(), ctx.randInt(1, 9)]; },
    beforeRoll() { return [1, 2]; }
  }`,
  storage: {},
  uiCode: "",
  uiCompiled: "",
  css: "",
  createdAt: 1,
  proposerColor: 0,
};

function game(): GameState {
  const initial = createRoomState({ roomId: 1, roomName: "Тест", capacity: 2, creatorId: 1, turnTimeout: 0 });
  const one = joinRoom(initial, { id: 1, username: "Первый" });
  const state = joinRoom(one, { id: 2, username: "Второй" });
  state.phase = "roll";
  state.order = null;
  state.round = 1;
  return state;
}

const roll = { op: "action", action: { action: "roll" }, userId: 1 } as const;
const persisted = <T>(value: T): T => JSON.parse(JSON.stringify(value));
describe("Recorded transitions", () => {
  it("replays VM time, both sources of random numbers, transient events and native dice", async () => {
    const base = game();
    const native = (await recordedTransition(base, roll))!;
    expect(native.record.draws.length).toBeGreaterThanOrEqual(2);
    expect(await replayStep(persisted(base), persisted(native.record))).toEqual(persisted(native.state));
    await expect(replayStep(base, { ...native.record, hash: "invalid" })).rejects.toThrow("Расхождение");
    base.players[0].pos = 38;
    const first = (await recordedTransition(base, { op: "activate", law: custom }))!;
    expect(first.state.laws[0].storage.data).toEqual([
      first.record.atMs,
      first.record.atMs,
      first.record.atMs,
      expect.any(Number),
      expect.any(Number),
    ]);
    expect(first.state.events).toContainEqual({ type: "LAW_ACTIVATED", lawId: "code" });
    expect(first.record.job).toEqual({ op: "activate", law: custom });
    const second = (await recordedTransition(first.state, roll))!;
    expect(second.state.events?.slice(0, 3)).toMatchObject([
      { type: "DICE_ROLLED", dice: [1, 2] },
      { type: "PLAYER_MOVED", path: [38, 39, 0, 1] },
      { type: "PASSED_START" },
    ]);
    const replay = await replayStep(persisted(base), persisted(first.record));
    expect(await replayStep(replay, persisted(second.record))).toEqual(persisted(second.state));
    expect(second.state).not.toHaveProperty("draws");
  });

  it("discards events of a failed hook and restores its checkpoint", async () => {
    const base = game();
    base.laws = [{ ...custom, code: "return {beforeRoll(me, ctx) {ctx.pay(me,123); throw new Error('сбой')}}" }];
    const result = (await recordedTransition(base, roll))!;
    expect(result.record.checkpoint).toBeDefined();
    expect(JSON.stringify(result.state.events)).not.toContain('"delta":123');
    expect(await replayStep(base, persisted(result.record))).toEqual(persisted(result.state));
  });

  it("records actual rent and the change of turn", async () => {
    const state = game();
    state.board[1].owner = 1;
    state.pending = { kind: "rent", amount: 100, cell: 1, ownerColor: 1 };
    state.phase = "resolve";
    const after = await transition(state, { op: "action", userId: 1, action: { action: "settle" } });
    expect(after.events).toContainEqual({ type: "RENT_PAID", playerId: 1, ownerColor: 1, cell: 1, amount: 100 });
    expect(after.events?.at(-1)).toMatchObject({ type: "TURN_ENDED", color: 0, nextColor: 1 });
  });
});

describe("Room command ordering", () => {
  it("runs another room while a worker is active and serializes actions after errors", async () => {
    const db = new AppDatabase(":memory:");
    const hub = new RoomHub(db);
    try {
      const user = (await db.createUser("Первый", "password"))!;
      const base = game();
      base.laws = [custom];
      db.insertRoom("Тест", user.id, base);
      db.insertRoom("Вторая", user.id, game());
      const order: string[] = [];
      const slow = hub.handleAction(1, user, roll.action).then(() => order.push("roll"));
      const invalid = expect(hub.handleAction(1, user, roll.action, base.revision)).rejects.toThrow("обновилось");
      const later = hub.handleAction(1, user, { action: "chat", message: "После" }).then(() => order.push("later"));
      const other = hub.handleAction(2, user, { action: "chat", message: "Сразу" }).then(() => order.push("other"));
      await Promise.all([slow, invalid, later, other]);
      expect(order).toEqual(["other", "roll", "later"]);
      expect(hub.getState(1)?.version).toBe(base.version + 2);
    } finally {
      hub.close();
      db.close();
    }
  });

  it("rejects stale worker results after another server writes the room", async () => {
    const db = new AppDatabase(":memory:");
    const first = new RoomHub(db);
    const other = new RoomHub(db);
    try {
      const user = (await db.createUser("Первый", "password"))!;
      const base = game();
      base.laws = [custom];
      db.insertRoom("Тест", user.id, base);
      const pending = expect(first.handleAction(1, user, roll.action, base.revision, "slow")).rejects.toThrow("обновилось");
      const latest = await other.handleAction(1, user, { action: "chat", message: "Новая версия" });
      expect(first.getState(1)?.version).toBe(latest.version);
      await pending;
      const retry = await first.handleAction(1, user, roll.action, base.revision, "slow");
      expect(retry.version).toBe(latest.version + 1);
      expect(retry.log).toContainEqual(expect.objectContaining({ text: "Первый: Новая версия" }));
      expect(retry.dice).toEqual([1, 2]);
    } finally {
      first.close();
      other.close();
      db.close();
    }
  });

  it("deduplicates submitted drafts, activates a prepared law and replays without the draft or model", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-law-"));
    const file = join(dir, "test.db");
    const db = new AppDatabase(file);
    const hub = new RoomHub(db);
    try {
      const user = (await db.createUser("Первый", "password"))!;
      const other = (await db.createUser("Второй", "password"))!;
      const base = game();
      db.insertRoom("Тест", user.id, base);
      db.saveDraft(user.id, 1, base.revision, { ...custom, preparedId: custom.id });
      const submit = () => hub.laws.submit(1, user, custom.id, base.revision, "vote");
      const [first, retry] = await Promise.all([submit(), submit()]);
      expect(retry.version).toBe(first.version);
      expect(first.players[0].cash).toBe(base.players[0].cash - base.rules.lawCost);
      await hub.handleAction(1, other, { action: "vote_law", vote: "yes" });
      await vi.waitFor(() => expect(hub.getState(1)?.laws).toHaveLength(1), { timeout: 4000 });
      const after = await hub.handleAction(1, user, roll.action);
      const { stdout } = await promisify(execFile)(process.execPath, ["scripts/replay-room.mjs", "1"], {
        env: { GOVNOPOLY_DB: file },
      });
      expect(JSON.parse(stdout)).toMatchObject({ commands: 4, checkpoints: 0, version: after.version });
    } finally {
      hub.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("buys once across concurrent retries and restart, then replays the SQLite history", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-"));
    const file = join(dir, "test.db");
    let db = new AppDatabase(file);
    let hub = new RoomHub(db);
    try {
      const user = (await db.createUser("Первый", "password"))!;
      const state = game();
      state.phase = "resolve";
      state.pending = { kind: "purchase", cell: 1, amount: 500 };
      db.insertRoom("Тест", user.id, state);
      const buy = () => hub.handleAction(1, user, { action: "buy_company" }, state.revision, "buy-1");
      const [a, b] = await Promise.all([buy(), buy()]);
      expect(a.version).toEqual(b.version);
      expect(a.players[0].cash).toBe(state.players[0].cash - 500);
      expect(a.events).toContainEqual({ type: "COMPANY_BOUGHT", playerId: 1, cell: 1, price: 500 });
      await expect(hub.handleAction(1, user, roll.action, undefined, "buy-1")).rejects.toThrow("Идентификатор");
      hub.close();
      db.close();
      db = new AppDatabase(file);
      hub = new RoomHub(db);
      expect((await buy()).version).toEqual(a.version);
      const after = await hub.handleAction(1, user, { action: "chat", message: "После" });
      const { stdout } = await promisify(execFile)(process.execPath, ["scripts/replay-room.mjs", "1"], {
        env: { GOVNOPOLY_DB: file },
      });
      expect(JSON.parse(stdout)).toMatchObject({ commands: 2, checkpoints: 0, version: after.version });
    } finally {
      hub.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
