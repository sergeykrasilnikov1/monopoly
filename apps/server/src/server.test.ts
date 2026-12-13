import { EventEmitter } from "node:events";
import { applyRoomUpdate, type GameState, type RoomUpdate } from "@govnopoly/shared";
import { describe, expect, it, vi } from "vitest";
import { RoomHub, type RoomSocket } from "./hub.js";
import { createApp } from "./index.js";

class TestSocket extends EventEmitter implements RoomSocket {
  readyState = 1;
  messages: Array<{ type: string; state?: GameState; update?: RoomUpdate }> = [];

  send(data: string): void {
    this.messages.push(JSON.parse(data));
  }

  close(): void {
    this.readyState = 3;
    this.emit("close");
  }
}

describe("Govnopoly v2 Server API Integration", () => {
  it("sends compact room updates with a fresh snapshot on reconnect and skips unchanged lobby cards", async () => {
    const { app, db, hub } = await createApp({ dbPath: ":memory:" });
    try {
      const user = (await db.createUser("Тест", "password123"))!;
      const room = hub.createRoom({ name: "Комната", creator: user, capacity: 2, turnTimeout: 0, aiLawsEnabled: false });
      const lobby = new TestSocket();
      const first = new TestSocket();
      hub.connectLobbySocket(lobby, user);
      const listRooms = vi.spyOn(db, "listRooms");
      await hub.connectRoomSocket(room.roomId, first, user, true);
      expect(listRooms).toHaveBeenCalledTimes(1);
      const initial = first.messages.at(-1)?.state;
      expect(initial?.players).toHaveLength(1);

      const second = new TestSocket();
      await hub.connectRoomSocket(room.roomId, second, user, true);
      expect(second.messages.at(-1)?.type).toBe("state");
      expect(first.messages).toHaveLength(1);
      const beforeChat = second.messages.at(-1)!.state!;
      expect(beforeChat).toMatchObject({ version: initial!.version, players: initial!.players });

      const token = db.createSession(user.id);
      const sendChat = (baseVersion: number) => app.inject({
        method: "POST",
        url: `/api/rooms/${room.roomId}/action`,
        headers: { cookie: `govnopoly_session=${token}` },
        payload: { action: "chat", message: "Привет", baseVersion },
      });
      const response = await sendChat(beforeChat.version);
      expect(response.statusCode).toBe(200);
      const { update } = response.json() as { update: RoomUpdate };
      expect(update.fields.board).toBeUndefined();
      expect(update.fields.laws).toBeUndefined();
      expect(update.tiles).toBeUndefined();
      expect(first.messages.at(-1)).toEqual(second.messages.at(-1));
      expect(first.messages.at(-1)?.update).toEqual(update);
      const next = applyRoomUpdate(beforeChat, update);
      expect(next?.log.at(-1)?.text).toBe("Тест: Привет");
      expect(next).toEqual(JSON.parse(JSON.stringify(hub.getState(room.roomId))));
      expect(listRooms).toHaveBeenCalledTimes(1);

      const fallback = (await sendChat(beforeChat.version)).json().state;
      expect(fallback?.version).toBe(next!.version + 1);
      first.close();
      const reconnected = new TestSocket();
      await hub.connectRoomSocket(room.roomId, reconnected, user, true);
      expect(reconnected.messages.at(-1)?.state?.log).toEqual(fallback.log);
      await hub.handleAction(room.roomId, user, { action: "set_timer", timeout: 30 });
      expect(listRooms).toHaveBeenCalledTimes(2);
      expect(lobby.messages.at(-1)?.type).toBe("rooms");
    } finally {
      await app.close();
    }
  });

  it("registers user, creates room, adds bot, rolls order, and activates an AI law end-to-end", async () => {
    // Ensure Demo-AI deterministic mode in test
    const savedCli = process.env.LLM_CLI_CMD;
    const savedApi = process.env.LLM_API_KEY;
    const savedUrl = process.env.LLM_API_URL;
    const savedGem = process.env.GEMINI_API_KEY;
    delete process.env.LLM_CLI_CMD;
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_API_URL;
    delete process.env.GEMINI_API_KEY;

    const { app, db, hub } = await createApp({ dbPath: ":memory:" });
    try {
      // 1. Register user
      const reg = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { username: "Сергей", password: "password123" },
      });
      expect(reg.statusCode).toBe(200);
      const cookie = reg.headers["set-cookie"] as string;
      expect(cookie).toContain("govnopoly_session=");
      const sessionCookie = cookie.split(";")[0];

      // 2. Create room with AI laws enabled
      const created = await app.inject({
        method: "POST",
        url: "/api/rooms",
        headers: { cookie: sessionCookie },
        payload: { name: "ТестГосдума", capacity: 2, turnTimeout: 0, aiLawsEnabled: true },
      });
      expect(created.statusCode).toBe(200);
      const createdBody = created.json() as { room: { id: number; name: string } };
      const roomId = createdBody.room.id;

      const human = db.findUserByUsername("Сергей")!;
      const s0 = await hub.connectRoomSocket(roomId, new TestSocket(), human);

      // 3. Add bot -> game starts in "order" phase
      const addedBot = await app.inject({
        method: "POST",
        url: "/api/rooms/" + roomId + "/action",
        headers: { cookie: sessionCookie },
        payload: { action: "add_bot", revision: s0.revision },
      });
      expect(addedBot.statusCode).toBe(200);
      let state = addedBot.json().state;
      expect(state.started).toBe(true);
      expect(state.phase).toBe("order");

      // Fast-forward to human's roll phase
      const live = hub.getState(roomId)!;
      live.phase = "roll";
      live.round = 1;
      live.turn = 0;
      live.order = null;
      live.version += 1;
      db.saveRoomState(roomId, live, live.version - 1);

      // 4. Propose a law ("Колесо фортуны" demo law with native React widget + onAction!)
      const proposed = await app.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/propose-law`,
        headers: { cookie: sessionCookie },
        payload: { prompt: "Добавь колесо фортуны", revision: live.revision },
      });
      expect(proposed.statusCode).toBe(200);
      state = proposed.json().state;
      expect(state.pending?.kind).toBe("law_vote");

      // 5. Bot votes YES -> triggers Phase 2 async compile + dry-run verify -> activates law!
      const botPlayer = state.players.find((p: { isBot: boolean }) => p.isBot);
      const botUser = db.findUserById(botPlayer.id)!;
      await hub.handleAction(roomId, botUser, { action: "vote_law", vote: "yes" }, state.revision);

      // Wait briefly for async Phase 2 demo verify & activation
      await vi.waitFor(() => expect(hub.getState(roomId)?.laws).toHaveLength(1), { timeout: 3500 });

      const afterLaw = hub.getState(roomId)!;
      expect(afterLaw.laws.length).toBe(1);
      expect(afterLaw.laws[0]).toMatchObject({ effect: "wheel", code: "", uiCompiled: "" });
      expect(afterLaw.phase).toBe("roll");

      // 6. Human spins the Fortune Wheel via law_action!
      const spin = () => app.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/action`,
        headers: { cookie: sessionCookie },
        payload: {
          action: "law_action",
          lawId: afterLaw.laws[0].id,
          name: "spin_wheel",
          commandId: "first-spin",
          payload: {},
          revision: afterLaw.revision,
          baseVersion: afterLaw.version,
        },
      });
      const [spun, retry] = await Promise.all([spin(), spin()]);
      expect(retry.statusCode).toBe(200);
      expect(hub.getState(roomId)?.version).toBe(afterLaw.version + 1);
      expect(spun.statusCode).toBe(200);
      const { update } = spun.json() as { update: RoomUpdate };
      expect(update.fields.laws).toBeUndefined();
      expect(update.laws?.[0][1].uiCompiled).toBeUndefined();
      const afterSpin = applyRoomUpdate(afterLaw, update);
      expect(afterSpin?.laws[0].storage.lastResult).toBeTruthy();
    } finally {
      await app.close();
      if (savedCli !== undefined) process.env.LLM_CLI_CMD = savedCli;
      if (savedApi !== undefined) process.env.LLM_API_KEY = savedApi;
      if (savedUrl !== undefined) process.env.LLM_API_URL = savedUrl;
      if (savedGem !== undefined) process.env.GEMINI_API_KEY = savedGem;
    }
  });
});

describe("Room persistence and API boundaries", () => {
  it("rejects invalid rooms, preserves encoded names and avoids bot name collisions", async () => {
    const { app, db, hub } = await createApp({ dbPath: ":memory:" });
    try {
      const user = (await db.createUser("Бот Валера", "password"))!;
      const headers = { cookie: `govnopoly_session=${db.createSession(user.id)}` };
      const create = (payload: object) => app.inject({ method: "POST", url: "/api/rooms", headers, payload });
      for (const invalid of [{ capacity: 2.5 }, { capacity: "3" }, { turnTimeout: -1 }, { name: ".." }]) {
        expect((await create({ name: "Комната", ...invalid })).statusCode).toBe(409);
      }
      const name = "100% %41 " + "Я".repeat(65);
      const { room } = (await create({ name })).json();
      const url = `/api/rooms/by-name/${encodeURIComponent(name)}`;
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await app.inject({ url, headers })).json().state.roomName).toBe(name);
      const state = await hub.connectRoomSocket(room.id, new TestSocket(), user);
      await expect(hub.handleAction(room.id, user, { action: "add_bot" }, 0)).rejects.toThrow("обновилось");
      const started = await hub.handleAction(room.id, user, { action: "add_bot" }, state.revision);
      expect(started.players[1].username).not.toBe(user.username);
      started.decks.news = [1, 2];
      const snapshot = await app.inject({ url, headers });
      expect(snapshot.json().state.decks.news).toEqual([]);
      const socket = new TestSocket();
      await hub.connectRoomSocket(room.id, socket, user, true);
      expect(socket.messages[0].state?.decks.news).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("expires sessions server-side and rejects cross-origin writes", async () => {
    const { app, db } = await createApp({ dbPath: ":memory:" });
    try {
      const user = (await db.createUser("Тест", "password"))!;
      const token = db.createSession(user.id);
      const cookie = `govnopoly_session=${token}`;
      const logout = (headers: Record<string,string>) => app.inject({ method: "POST", url: "/api/auth/logout", headers });
      expect((await logout({ cookie, origin: "https://other.example" })).statusCode).toBe(403);
      expect(db.getUserBySession(token)?.id).toBe(user.id);
      expect((await logout({ cookie })).statusCode).toBe(200);
      expect(db.getUserBySession(token)).toBeNull();
      const other = db.createSession(user.id);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.advanceTimersByTime(31 * 86400 * 1000);
      expect(db.getUserBySession(other)).toBeNull();
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  });

  it("restores active games beyond the lobby limit and cancels timers on close", async () => {
    const { app, db, hub } = await createApp({ dbPath: ":memory:" });
    try {
      const creator = (await db.createUser("Иван", "password"))!;
      const create = (name: string) => hub.createRoom({ creator, name, capacity: 2, aiLawsEnabled: false, turnTimeout: 30 });
      const { roomId } = create("Старая партия");
      await hub.connectRoomSocket(roomId, new TestSocket(), creator);
      await hub.handleAction(roomId, creator, { action: "add_bot" });
      for (let i = 0; i < 81; i++) create(`Новая ${i}`);
      expect(db.listRooms().some((r) => r.id === roomId)).toBe(false);
      hub.close();
      vi.useFakeTimers();
      const restored = new RoomHub(db);
      restored.restoreTimers();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(31000);
      expect(restored.getState(roomId)?.dice).toHaveLength(1);
      restored.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  });
});
