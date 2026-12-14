import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createRoomState, joinRoom, transition, verifyIsolatedLaw } from "@govnopoly/engine";
import { LAW_EFFECTS, type LawRecord } from "@govnopoly/shared";
import { requests } from "@govnopoly/shared/transport";
import { AppDatabase } from "./db.js";
import { RoomHub } from "./hub.js";
import { createApp } from "./index.js";

const law: LawRecord = {
  id: "test", title: "Тест", summary: "Тест", drawback: "", rounds: 3, prompt: "Тест", estimatedSeconds: 1,
  code: "", uiCode: "", uiCompiled: "", css: "", storage: {}, proposerColor: 0, createdAt: 1,
};

function game() {
  const state = createRoomState({ roomId: 1, roomName: "Тест", capacity: 2, creatorId: 1, turnTimeout: 30 });
  const first = joinRoom(state, { id: 1, username: "Первый" });
  const started = joinRoom(first, { id: 2, username: "Второй", isBot: true });
  started.phase = "roll";
  started.order = null;
  started.round = 1;
  return started;
}

describe("Law execution boundary", () => {
  it("runs all native effects without backend or UI source and persists templates", async () => {
    const db = new AppDatabase(":memory:");
    try {
      for (const effect of LAW_EFFECTS) {
        const template = { ...law, title: effect, id: effect, effect, storage: {} };
        db.saveLawPreset(template);
        expect(db.getLawPreset(effect)).toMatchObject({ effect, code: "", uiCompiled: "" });
        const state = await transition(game(), { op: "activate", law: template });
        if (effect === "goldenDice") expect(state.rules.diceCount).toBe(3);
        if (effect === "rent") expect(state.rules.taxAmount).toBe(Math.floor(state.baseRules.taxAmount / 2));
        if (effect === "reverse") expect(state.rules.moveDirection).toBe(-1);
        if (effect === "discount") expect(state.rules.requireMonopolyToBuild).toBe(false);
        if (effect === "wheel") {
          const spin = { op: "action", userId: 1, action: { action: "law_action", lawId: effect, name: "spin_wheel" } } as const;
          const after = await transition(state, spin);
          expect(after.laws[0].storage.lastResult).toBeTruthy();
          await expect(transition(after, spin)).rejects.toThrow("уже крутили");
          expect(after.laws).toHaveLength(1);
        }
      }
    } finally { db.close(); }
  });

  it("rejects mixed templates, invalid widgets and protected metadata changes", async () => {
    const state = game();
    const code = "return { onActivate(ctx){ ctx.state.creatorId = 42; } }";
    expect((await verifyIsolatedLaw({ ...law, code, effect: "discount" }, state)).ok).toBe(false);
    expect((await verifyIsolatedLaw({ ...law, uiCode: "return () => { while (true) {} }" }, state)).ok).toBe(false);
    await expect(transition(state, { op: "activate", law: { ...law, code } })).rejects.toThrow("целостность");
    expect(state.creatorId).toBe(1);
    expect(state.laws).toHaveLength(0);
  });

  it("handles a bot using a jail card and rolling in a single isolated step", async () => {
    const state = game();
    state.turn = 1;
    state.players[1].inPrison = true;
    state.players[1].jailCards = 1;
    state.laws = [{ ...law, code: "return { modifyRules(rules) { rules.diceCount = 1; } }" }];
    const next = (await transition(state, { op: "bot" }))!;
    expect(next.version).toBe(state.version + 2);
    expect(next.players[1].jailCards).toBe(0);
    expect(next.dice).toHaveLength(1);
  });
});

describe("SQLite room ownership", () => {
  it("backfills a legacy database, rejects stale writers and fences expired leases", () => {
    const dir = mkdtempSync(join(tmpdir(), "govnopoly-"));
    const dbPath = join(dir, "test.sqlite3");
    const legacy = new DatabaseSync(dbPath);
    legacy.exec("CREATE TABLE rooms(id INTEGER PRIMARY KEY, name TEXT, creator_id INTEGER, state_json TEXT, created_at INTEGER, updated_at INTEGER)");
    const state = game();
    legacy.prepare("INSERT INTO rooms VALUES(1,'Тест',1,?,0,0)").run(JSON.stringify(state));
    legacy.close();
    const db = new AppDatabase(dbPath);
    const other = new AppDatabase(dbPath);
    const hub = new RoomHub(other);
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      expect(hub.getState(1)?.version).toBe(state.version);
      expect(db.listRooms()[0].players).toHaveLength(2);
      expect(db.claimTimer(1, "first", Date.now() + 1000)).toBe(true);
      expect(other.claimTimer(1, "second", Date.now() + 1000)).toBe(false);
      vi.advanceTimersByTime(1001);
      expect(other.claimTimer(1, "second", Date.now() + 1000)).toBe(true);
      const next = { ...state, version: state.version + 1, turnTimeout: 60 };
      expect(() => db.saveRoomState(1, next, state.version, "first")).toThrow("обновилось");
      other.saveRoomState(1, next, state.version, "second");
      expect(() => db.saveRoomState(1, next, state.version)).toThrow("обновилось");
      expect(hub.getState(1)?.turnTimeout).toBe(60);
      expect(db.listRooms()[0].turnTimeout).toBe(60);
    } finally {
      vi.useRealTimers();
      hub.close();
      db.close();
      other.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("evicts least recently used snapshots while retaining persisted rooms", async () => {
    const db = new AppDatabase(":memory:");
    const hub = new RoomHub(db);
    try {
      const creator = (await db.createUser("Игрок", "test"))!;
      const create = (name: string) => hub.createRoom({ creator, name, capacity: 2, aiLawsEnabled: false, turnTimeout: 0 });
      const first = create("Первая");
      const second = create("Вторая");
      for (let i = 0; i < 126; i++) create("Тест" + i);
      expect(hub.getState(first.roomId)).toBe(first);
      create("Последняя");
      expect(hub.getState(first.roomId)).toBe(first);
      const reloaded = hub.getState(second.roomId);
      expect(reloaded).not.toBe(second);
      expect(reloaded).toEqual(second);
    } finally {
      hub.close();
      db.close();
    }
  });

  it("executes a deadline exactly once when two schedulers restore the same game", async () => {
    const db = new AppDatabase(":memory:");
    const a = new RoomHub(db);
    const b = new RoomHub(db);
    try {
      const owner = (await db.createUser("Игрок", "test"))!;
      const state = game();
      state.phase = "order";
      state.order = { pending: [0, 1], candidates: [0, 1], rolls: {} };
      state.turnDeadline = Date.now() / 1000 + 1;
      db.insertRoom("Тест", owner.id, state);
      vi.useFakeTimers();
      a.restoreTimers();
      b.restoreTimers();
      await vi.advanceTimersByTimeAsync(1200);
      expect(b.getState(1)?.version).toBe(state.version + 1);
      a.close();
      await vi.advanceTimersByTimeAsync(6000);
      expect(b.getState(1)?.version).toBeGreaterThan(state.version + 1);
    } finally {
      a.close();
      b.close();
      vi.useRealTimers();
      db.close();
    }
  });
});

describe("Transport and quotas", () => {
  it("checks nested commands and WebSocket pings", () => {
    for (const input of [
      { action: "roll", revision: "1" }, { action: "set_fast_mode", enabled: 1 },
      { action: "law_action", name: "play", payload: { data: "a".repeat(5000) } },
      { action: "law_action", name: "play", payload: { nested: { constructor: 3 } } },
      { action: "build", cell: -1 }, { action: "unknown" },
    ]) expect(requests.action.safeParse(input).success).toBe(false);
    expect(requests.ping.safeParse({ type: "ping", ts: 4.7 }).success).toBe(true);
    expect(requests.ping.safeParse({ type: "ping", ts: {} }).success).toBe(false);
  });

  it("limits registration by IP and generation by user, then resets the window", async () => {
    const { app, db } = await createApp({ dbPath: ":memory:" });
    try {
      const user = (await db.createUser("Тест", "password"))!;
      const headers = { cookie: "govnopoly_session=" + db.createSession(user.id) };
      vi.useFakeTimers({ toFake: ["Date"] });
      const register = () => app.inject({ method: "POST", url: "/api/auth/register", payload: { username: "", password: "" } });
      for (let i = 0; i < 10; i++) expect((await register()).statusCode).toBe(400);
      expect((await register()).statusCode).toBe(429);
      const propose = () => app.inject({ method: "POST", url: "/api/rooms/999/propose-law", headers, payload: { prompt: "Тест", revision: 1 } });
      for (let i = 0; i < 6; i++) expect((await propose()).statusCode).toBe(409);
      expect((await propose()).statusCode).toBe(429);
      vi.advanceTimersByTime(60001);
      expect((await propose()).statusCode).toBe(409);
      expect((await register()).statusCode).toBe(400);
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  });
});
