import { RoomCommands, commandKey } from "./room-commands.js";
import { requests } from "@govnopoly/shared/transport";
import { equalJson, type GameAction, type GameState } from "@govnopoly/shared";
import { GameError, checkCanAddBot, createRoomState } from "@govnopoly/engine";
import { roomSummaryFields, type AppDatabase, type DbUser } from "./db.js";
import { LawJobs } from "./law-jobs.js";
import { RoomScheduler } from "./room-scheduler.js";
import { clientState, createRoomUpdate } from "./room-update.js";

export interface RoomSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "close", cb: () => void): unknown;
  on(event: "message", cb: (raw: unknown) => void): unknown;
}

interface SocketClient {
  socket: RoomSocket;
  userId: number;
  username: string;
  compact?: boolean;
  hasSnapshot?: boolean;
}

function lobbyRoomChanged(previous: GameState, next: GameState): boolean {
  const { phase: previousPhase, ...previousFields } = roomSummaryFields(previous);
  const { phase: nextPhase, ...nextFields } = roomSummaryFields(next);
  return (previousPhase === "finished") !== (nextPhase === "finished") || !equalJson(previousFields, nextFields);
}

export class RoomHub {
  private rooms = new Map<number, GameState>();
  private socketsByRoom = new Map<number, Set<SocketClient>>();
  private lastBroadcast = new Map<number, GameState>();
  private lobbySockets = new Set<SocketClient>();
  private closed = false;
  private scheduler: RoomScheduler;
  private commands: RoomCommands;
  readonly laws: LawJobs;

  constructor(private db: AppDatabase) {
    const read = (id: number) => this.getState(id);
    this.commands = new RoomCommands(db, read, (before, state, left) => this.publish(before, state, left));
    this.laws = new LawJobs(db, read, this.commands, (state) => this.scheduler.schedule(state));
    this.scheduler = new RoomScheduler(db, read, this.commands, (id, owner) =>
      this.laws.triggerLawImplementation(id, owner),
    );
  }

  private remember(state: GameState) {
    this.rooms.delete(state.roomId);
    this.rooms.set(state.roomId, state);
    if (this.rooms.size > 128) this.rooms.delete(this.rooms.keys().next().value!);
    return state;
  }

  getState(roomId: number): GameState | null {
    if (this.closed) return null;
    const cached = this.rooms.get(roomId);
    if (cached && cached.version === this.db.roomVersion(roomId)) return this.remember(cached);
    const record = this.db.getRoomById(roomId);
    return record ? this.remember(record.state) : null;
  }

  getStateByName(name: string): GameState | null {
    const record = this.db.getRoomByName(name);
    if (!record || this.closed) return null;
    const cached = this.rooms.get(record.id);
    return this.remember(cached?.version === record.state.version ? cached : record.state);
  }

  createRoom(params: {
    name: string;
    creator: DbUser;
    capacity: number;
    turnTimeout: number;
    aiLawsEnabled: boolean;
  }): GameState {
    const cleanName = params.name.trim();
    if (cleanName === "..") throw new GameError("Выберите другое название комнаты.");
    if (cleanName.length < 2 || cleanName.length > 80 || /[\uD800-\uDFFF]/u.test(cleanName)) {
      throw new GameError("Название комнаты: от 2 до 80 символов.");
    }
    if (this.db.getRoomByName(cleanName)) {
      throw new GameError("Комната с таким названием уже существует.");
    }
    const state = createRoomState({
      roomId: 0,
      roomName: cleanName,
      creatorId: params.creator.id,
      capacity: params.capacity,
      turnTimeout: params.turnTimeout,
      aiLawsEnabled: params.aiLawsEnabled,
    });
    this.db.insertRoom(cleanName, params.creator.id, state);
    this.remember(state);
    this.broadcastLobbyRooms();
    return state;
  }

  createOrGetRematch(roomId: number, user: DbUser): { id: number; name: string } {
    const record = this.db.getRoomById(roomId);
    if (!record) throw new GameError("Комната не найдена.");
    const state = this.getState(roomId)!;
    if (state.phase !== "finished") {
      throw new GameError("Реванш доступен после завершения партии.");
    }
    if (!(state.finalPlayers ?? state.players).some((player) => player.id === user.id)) {
      throw new GameError("Реванш доступен только участникам партии.");
    }
    if (record.rematchRoomName) {
      const existing = this.db.getRoomByName(record.rematchRoomName);
      if (existing && !existing.state.started) {
        return { id: existing.id, name: existing.name };
      }
    }
    const base = record.name
      .split(" · реванш")[0]
      .slice(0, 65)
      .replace(/[\uD800-\uDBFF]$/, "");
    let candidate = `${base} · реванш`;
    let suffix = 2;
    while (this.db.getRoomByName(candidate)) {
      candidate = `${base} · реванш ${suffix}`;
      suffix++;
    }
    const created = this.createRoom({
      name: candidate,
      creator: user,
      capacity: state.capacity,
      turnTimeout: state.turnTimeout,
      aiLawsEnabled: state.aiLawsEnabled,
    });
    this.db.setRematchRoomName(roomId, created.roomName);
    return { id: created.roomId, name: created.roomName };
  }

  private getConnectedUserIds(roomId: number): Set<number> {
    const set = new Set<number>();
    const clients = this.socketsByRoom.get(roomId);
    if (clients) {
      for (const c of clients) set.add(c.userId);
    }
    return set;
  }

  connectRoomSocket(roomId: number, socket: RoomSocket, user: DbUser, compact = false) {
    const client: SocketClient = { socket, userId: user.id, username: user.username, compact };
    let closed = false;
    socket.on("message", (raw) => {
      try {
        const msg = requests.ping.safeParse(JSON.parse(String(raw)));
        if (msg.success) this.sendJson(socket, { type: "pong", ts: msg.data.ts });
      } catch {
        // ignore malformed frames
      }
    });
    socket.on("close", () => {
      closed = true;
      const bucket = this.socketsByRoom.get(roomId);
      if (bucket?.delete(client) && !bucket.size) {
        this.socketsByRoom.delete(roomId);
        this.lastBroadcast.delete(roomId);
      }
      if (this.closed) return;
      void this.commands
        .run(roomId, async (cur) => {
          if (!cur.started && !this.getConnectedUserIds(roomId).has(user.id) && cur.players.some((p) => p.id === user.id))
            await this.commands.apply(cur, { op: "action", userId: user.id, action: { action: "leave" } });
        })
        .catch(() => {
          /* A closed room has no seat to release. */
        });
    });

    return this.commands.run(roomId, async (state) => {
      if (closed) return state;
      const updated = await this.commands.apply(state, {
        op: "join",
        user: { id: user.id, username: user.username, avatar: user.avatar },
        connected: [...this.getConnectedUserIds(roomId)],
      });
      if (!closed) {
        const bucket = this.socketsByRoom.get(roomId) ?? new Set<SocketClient>();
        this.socketsByRoom.set(roomId, bucket);
        bucket.add(client);
        this.sendJson(socket, { type: "state", state: { ...clientState(updated), serverTime: Date.now() / 1000 } });
        client.hasSnapshot = true;
        if (!this.lastBroadcast.has(roomId)) this.lastBroadcast.set(roomId, updated);
      }
      return updated;
    });
  }

  connectLobbySocket(socket: RoomSocket, user: DbUser): void {
    const client: SocketClient = { socket, userId: user.id, username: user.username };
    this.lobbySockets.add(client);
    this.broadcastLobbyPresence();
    this.sendJson(socket, { type: "rooms", rooms: this.db.listRooms() });

    socket.on("close", () => {
      this.lobbySockets.delete(client);
      this.broadcastLobbyPresence();
    });
  }

  handleAction(roomId: number, user: DbUser, action: GameAction, expectedRevision?: number, commandId?: string) {
    const key = commandKey(user.id, commandId, { action, expectedRevision });
    return this.commands.run(roomId, (state) => {
      if (this.db.alreadyApplied(roomId, key)) return state;
      if (action.action === "add_bot") {
        checkCanAddBot(state, user.id, expectedRevision);
        const bot = this.db.getOrCreateFreeBot(state.players.map((p) => p.id));
        return this.commands.apply(
          state,
          { op: "join", user: { id: bot.id, username: bot.username, avatar: bot.avatar, isBot: true } },
          { key },
        );
      }
      return this.commands.apply(
        state,
        { op: "action", userId: user.id, action, revision: expectedRevision },
        { key, left: action.action === "leave" ? user.id : undefined },
      );
    });
  }

  private publish(previous: GameState, state: GameState, leftUserId?: number): void {
    const roomId = state.roomId;
    this.remember(state);
    this.broadcastRoom(roomId, state, leftUserId);
    if (this.lobbySockets.size > 0 && lobbyRoomChanged(previous, state)) {
      this.broadcastLobbyRooms();
    }
    this.scheduler.schedule(state);
    if (state.lawFault && state.lawFault.version !== previous.lawFault?.version) {
      const broken = previous.laws.find((l) => l.id === state.lawFault?.id);
      if (broken) this.laws.recover(state, broken);
    }
  }

  private sendJson(socket: RoomSocket, payload: unknown): void {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(payload));
    }
  }

  private broadcastRoom(roomId: number, state: GameState, leftUserId?: number): void {
    const clients = this.socketsByRoom.get(roomId);
    if (!clients) return;
    const previous = this.lastBroadcast.get(roomId);
    let snapshot: string | undefined;
    let incremental: string | undefined;
    for (const c of clients) {
      if (c.socket.readyState === 1) {
        if (c.compact && c.hasSnapshot && previous) {
          incremental ??= JSON.stringify({ type: "update", update: createRoomUpdate(previous, state), left: leftUserId });
          c.socket.send(incremental);
        } else {
          snapshot ??= JSON.stringify({ type: "state", state: clientState(state), left: leftUserId });
          c.socket.send(snapshot);
          c.hasSnapshot = true;
        }
        if (leftUserId && c.userId === leftUserId) {
          c.socket.close(4403, "left");
        }
      }
    }
    if (this.socketsByRoom.has(roomId)) this.lastBroadcast.set(roomId, state);
  }

  private broadcastLobbyPresence(): void {
    const users = [...new Set([...this.lobbySockets].map((c) => c.username))].sort();
    const payload = JSON.stringify({ type: "presence", users });
    for (const c of this.lobbySockets) {
      if (c.socket.readyState === 1) c.socket.send(payload);
    }
  }

  private broadcastLobbyRooms(): void {
    if (this.lobbySockets.size === 0) return;
    const payload = JSON.stringify({ type: "rooms", rooms: this.db.listRooms() });
    for (const c of this.lobbySockets) {
      if (c.socket.readyState === 1) c.socket.send(payload);
    }
  }

  restoreTimers(): void {
    for (const state of this.db.activeRooms()) {
      this.scheduler.schedule(this.remember(state));
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.laws.close();
    this.scheduler.close();
    this.rooms.clear();
  }
}
