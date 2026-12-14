import type { ReplayEntry } from "@govnopoly/engine";
import type { CommandKey } from "./room-commands.js";
import { isLawEffect, parseLawSpec, type LawLibraryItem } from "@govnopoly/shared";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import bcrypt from "bcryptjs";
import type { GameState, LawRecord, RoomSummary, SavedLawPreset, UserSummary } from "@govnopoly/shared";
import { BOT_NAMES, GameError } from "@govnopoly/engine";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../../..");

export const SESSION_SECONDS = 30 * 24 * 60 * 60;

export interface DbUser extends UserSummary {
  passwordHash: string;
  isBot: boolean;
}

export function roomSummaryFields(state: GameState): Omit<RoomSummary, "id" | "name" | "createdAt"> {
  return {
    creatorId: state.creatorId,
    capacity: state.capacity,
    turnTimeout: state.turnTimeout,
    aiLawsEnabled: state.aiLawsEnabled,
    started: state.started,
    phase: state.phase,
    winner: state.winner,
    players: (state.finalPlayers ?? state.players).map((p) => ({
      id: p.id,
      name: p.displayName,
      color: p.color,
      isBot: p.isBot,
      lost: p.lost,
    })),
  };
}

export class AppDatabase {
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    const rawPath = dbPath ?? process.env.GOVNOPOLY_DB ?? path.join(ROOT_DIR, "govnopoly_v2.sqlite3");
    const resolved = rawPath === ":memory:" ? rawPath : path.isAbsolute(rawPath) ? rawPath : path.resolve(ROOT_DIR, rawPath);
    if (resolved !== ":memory:") {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    }
    this.db = new DatabaseSync(resolved);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS quotas (
        key TEXT PRIMARY KEY, until INTEGER NOT NULL, hits INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS quota_expiration ON quotas(until);

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        avatar TEXT,
        full_animation INTEGER NOT NULL DEFAULT 1,
        is_bot INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS sessions_created_at ON sessions(created_at);

      CREATE TABLE IF NOT EXISTS rooms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        creator_id INTEGER NOT NULL REFERENCES users(id),
        state_json TEXT NOT NULL,
        rematch_room_name TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS replay_initial (
        room_id INTEGER PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, state_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_history (
        room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, version INTEGER NOT NULL,
        entry TEXT NOT NULL, user_id INTEGER, command_id TEXT, fingerprint TEXT,
        PRIMARY KEY(room_id, version), UNIQUE(room_id, user_id, command_id)
      );

      CREATE TABLE IF NOT EXISTS law_drafts (
        id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), room_id INTEGER NOT NULL REFERENCES rooms(id),
        revision INTEGER NOT NULL, record TEXT NOT NULL, created_at INTEGER NOT NULL, submitted INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS draft_time ON law_drafts(created_at);
      CREATE TABLE IF NOT EXISTS law_cache (
        key TEXT PRIMARY KEY, spec TEXT NOT NULL, used_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS law_feedback (
        law_id TEXT NOT NULL REFERENCES saved_laws(id), user_id INTEGER NOT NULL REFERENCES users(id),
        favorite INTEGER NOT NULL DEFAULT 0, rating INTEGER CHECK(rating BETWEEN 1 AND 5),
        PRIMARY KEY(law_id,user_id)
      );
      CREATE TABLE IF NOT EXISTS law_history (
        user_id INTEGER NOT NULL REFERENCES users(id), law_id TEXT NOT NULL REFERENCES saved_laws(id),
        at INTEGER NOT NULL, PRIMARY KEY(user_id,law_id)
      );
      CREATE TABLE IF NOT EXISTS law_faults (
        room_id INTEGER NOT NULL, law_id TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, repair_id TEXT
      );

      CREATE TABLE IF NOT EXISTS saved_laws (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        drawback TEXT NOT NULL DEFAULT '',
        rounds INTEGER NOT NULL DEFAULT 3,
        prompt TEXT NOT NULL,
        code TEXT NOT NULL DEFAULT '',
        ui_code TEXT NOT NULL DEFAULT '',
        ui_compiled TEXT NOT NULL DEFAULT '',
        css TEXT NOT NULL DEFAULT '',
        uses INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
    `);
    this.migrate();
  }

  private migrate() {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [table, name, definition] of [
        ["saved_laws", "effect", "TEXT"],
        ["saved_laws", "spec", "TEXT"],
        ["rooms", "summary_json", "TEXT"],
        ["rooms", "version", "INTEGER NOT NULL DEFAULT -1"],
        ["rooms", "timer_owner", "TEXT"],
        ["rooms", "timer_until", "INTEGER NOT NULL DEFAULT 0"],
      ]) {
        if (!this.db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?").get(table, name)) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
        }
      }
      const backfill = this.db.prepare("UPDATE rooms SET version=?, summary_json=? WHERE id=?");
      for (const row of this.db.prepare("SELECT id, state_json FROM rooms WHERE summary_json IS NULL").iterate()) {
        const state: GameState = JSON.parse(String(row.state_json));
        backfill.run(state.version, JSON.stringify(roomSummaryFields(state)), Number(row.id));
      }
      this.db.exec("CREATE INDEX IF NOT EXISTS room_order ON rooms(created_at DESC, id DESC); COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  consumeQuota(key: string, limit: number): boolean {
    const now = Date.now();
    this.db.prepare("DELETE FROM quotas WHERE until<=?").run(now);
    return Boolean(this.db.prepare(`
      INSERT INTO quotas(key, until, hits) VALUES(?, ?, 1)
      ON CONFLICT(key) DO UPDATE SET hits=hits+1 WHERE hits < ?
    `).run(key, now + 60000, limit).changes);
  }

  private mapUser(row: Record<string, unknown> | undefined): DbUser | null {
    if (!row) return null;
    return {
      id: Number(row.id),
      username: String(row.username),
      passwordHash: String(row.password_hash),
      avatar: row.avatar ? String(row.avatar) : null,
      fullAnimation: Boolean(row.full_animation),
      isBot: Boolean(row.is_bot),
    };
  }

  toSummary(u: DbUser): UserSummary {
    return { id: u.id, username: u.username, avatar: u.avatar, fullAnimation: u.fullAnimation };
  }

  async createUser(username: string, password: string): Promise<DbUser | null> {
    const hash = await bcrypt.hash(password, 10);
    return this.insertUser(username, hash);
  }

  private insertUser(username: string, hash: string, isBot = false): DbUser | null {
    const now = Date.now();
    const stmt = this.db.prepare(
      "INSERT INTO users (username, password_hash, full_animation, is_bot, created_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT(username) DO NOTHING",
    );
    const info = stmt.run(username, hash, isBot ? 1 : 0, now);
    return info.changes ? this.findUserById(Number(info.lastInsertRowid)) : null;
  }

  findUserByUsername(username: string): DbUser | null {
    const row = this.db.prepare("SELECT * FROM users WHERE username = ?").get(username) as Record<string, unknown> | undefined;
    return this.mapUser(row);
  }

  findUserById(id: number): DbUser | null {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return this.mapUser(row);
  }

  verifyPassword(user: DbUser, password: string): Promise<boolean> {
    return bcrypt.compare(password, user.passwordHash);
  }

  updateUserProfile(userId: number, patch: { avatar?: string | null; fullAnimation?: boolean }): DbUser | null {
    const current = this.findUserById(userId);
    if (!current) return null;
    const avatar = patch.avatar !== undefined ? patch.avatar : current.avatar;
    const fullAnim = patch.fullAnimation !== undefined ? (patch.fullAnimation ? 1 : 0) : (current.fullAnimation ? 1 : 0);
    this.db.prepare("UPDATE users SET avatar = ?, full_animation = ? WHERE id = ?").run(avatar, fullAnim, userId);
    return this.findUserById(userId);
  }

  createSession(userId: number): string {
    this.db.prepare("DELETE FROM sessions WHERE created_at <= ?").run(Date.now() - SESSION_SECONDS * 1000);
    const token = crypto.randomBytes(32).toString("hex");
    this.db.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)").run(token, userId, Date.now());
    return token;
  }

  getUserBySession(token: string | undefined): DbUser | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.created_at > ?`,
      )
      .get(token, Date.now() - SESSION_SECONDS * 1000) as Record<string, unknown> | undefined;
    return this.mapUser(row);
  }

  deleteSession(token: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  }

  getOrCreateFreeBot(excludeIds: number[]): DbUser {
    const excludeSet = new Set(excludeIds);
    const existingBots = this.db
      .prepare("SELECT * FROM users WHERE is_bot = 1 ORDER BY id ASC")
      .all() as Record<string, unknown>[];
    for (const row of existingBots) {
      const bot = this.mapUser(row)!;
      if (!excludeSet.has(bot.id)) return bot;
    }
    // Bot accounts never authenticate. A conflicting human username just skips this candidate.
    for (let i = 0; ; i++) {
      const name = BOT_NAMES[i] ?? `Бот #${i - BOT_NAMES.length + 1}`;
      const bot = this.insertUser(name, "!", true);
      if (bot) return bot;
    }
  }

  insertRoom(name: string, creatorId: number, state: GameState): number {
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const info = this.db
        .prepare("INSERT INTO rooms (name, creator_id, state_json, created_at, updated_at) VALUES (?, ?, '{}', ?, ?)")
        .run(name, creatorId, now, now);
      state.roomId = Number(info.lastInsertRowid);
      this.saveRoomState(state.roomId, state, -1);
      this.db.exec("COMMIT");
      return state.roomId;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  saveRoomState(roomId: number, state: GameState, expected: number, owner?: string): void {
    if (roomId !== state.roomId || state.version <= expected) throw new GameError("Неверная версия партии.");
    const result = this.db.prepare(`
      UPDATE rooms SET state_json=?, summary_json=?, version=?, updated_at=?
      WHERE id=? AND version=? AND (? IS NULL OR (timer_owner=? AND timer_until>?))
    `).run(JSON.stringify({ ...state, fx: [] }), JSON.stringify(roomSummaryFields(state)),
      state.version, Date.now(), roomId, expected, owner ?? null, owner ?? null, Date.now());
    if (!result.changes) throw new GameError("Состояние партии обновилось. Повторите действие.");
  }

  alreadyApplied(roomId: number, key?: CommandKey) {
    if (!key) return false;
    const row = this.db.prepare("SELECT fingerprint FROM room_history WHERE room_id=? AND user_id=? AND command_id=?")
      .get(roomId, key.userId, key.id);
    if (row && row.fingerprint !== key.fingerprint) throw new GameError("Идентификатор уже использован для другой команды.");
    return !!row;
  }

  commitTransition(before: GameState, state: GameState, entry: ReplayEntry,
    { key, owner, draftId }: { key?: CommandKey; owner?: string; draftId?: string }) {
    const id = before.roomId;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.alreadyApplied(id, key)) {
        this.db.exec("COMMIT");
        return false;
      }
      // Capture the first pre-image, including legacy rooms, without serializing it on every write.
      this.db.prepare("INSERT INTO replay_initial SELECT id, state_json FROM rooms WHERE id=? AND NOT EXISTS (SELECT 1 FROM replay_initial WHERE room_id=rooms.id)").run(id);
      this.saveRoomState(id, state, before.version, owner);
      this.db.prepare("INSERT INTO room_history(room_id,version,entry,user_id,command_id,fingerprint) VALUES(?,?,?,?,?,?)")
        .run(id, state.version, JSON.stringify(entry), key?.userId ?? null, key?.id ?? null, key?.fingerprint ?? null);
      if (draftId) this.markSubmitted(draftId);
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  roomVersion(roomId: number) {
    return this.db.prepare("SELECT version FROM rooms WHERE id=?").get(roomId)?.version;
  }

  claimTimer(roomId: number, owner: string, until: number): boolean {
    return Boolean(this.db.prepare(`
      UPDATE rooms SET timer_owner=?, timer_until=?
      WHERE id=? AND (timer_owner=? OR timer_until<=?)
    `).run(owner, until, roomId, owner, Date.now()).changes);
  }

  releaseTimers(owner: string, id?: number) {
    this.db.prepare("UPDATE rooms SET timer_owner=NULL, timer_until=0 WHERE timer_owner=? AND (? IS NULL OR id=?)")
      .run(owner, id ?? null, id ?? null);
  }

  getRoomById(roomId: number) {
    return this.readRoom("id", roomId);
  }

  getRoomByName(name: string) {
    return this.readRoom("name", name);
  }

  private readRoom(column: "id" | "name", value: number | string) {
    const row = this.db.prepare(`SELECT * FROM rooms WHERE ${column} = ?`).get(value);
    if (!row) return null;
    return {
      id: Number(row.id),
      name: String(row.name),
      state: JSON.parse(String(row.state_json)) as GameState,
      rematchRoomName: row.rematch_room_name ? String(row.rematch_room_name) : null,
      createdAt: Number(row.created_at),
    };
  }

  activeRooms(): GameState[] {
    const rows = this.db.prepare(`
      SELECT state_json FROM rooms
      WHERE json_extract(summary_json, '$.started') = 1 AND json_extract(summary_json, '$.phase') <> 'finished'
    `).all();
    return rows.map((row) => JSON.parse(String(row.state_json)) as GameState);
  }

  setRematchRoomName(roomId: number, rematchName: string): void {
    this.db.prepare("UPDATE rooms SET rematch_room_name = ? WHERE id = ?").run(rematchName, roomId);
  }

  listRooms(): RoomSummary[] {
    const rows = this.db
      .prepare("SELECT id, name, summary_json, created_at FROM rooms ORDER BY created_at DESC, id DESC LIMIT 80")
      .all() as Record<string, unknown>[];
    return rows.map((row) => {
      return {
        id: Number(row.id),
        name: String(row.name),
        ...JSON.parse(String(row.summary_json)),
        createdAt: Number(row.created_at),
      };
    });
  }

  saveDraft(user: number, room: number, revision: number, record: LawRecord) {
    this.db.prepare("DELETE FROM law_drafts WHERE created_at < ? AND (submitted=0 OR id NOT IN (SELECT json_extract(state_json,'$.pending.plan.preparedId') FROM rooms WHERE json_extract(summary_json,'$.phase')='resolve' AND json_extract(state_json,'$.pending.plan.preparedId') IS NOT NULL))")
      .run(Date.now() - 3600000);
    this.db.prepare("INSERT INTO law_drafts(id,user_id,room_id,revision,record,created_at) VALUES(?,?,?,?,?,?)")
      .run(record.id, user, room, revision, JSON.stringify(record), Date.now());
  }

  draft(id: string, room: number, user?: number, revision?: number): LawRecord | undefined {
    const row = this.db.prepare("SELECT * FROM law_drafts WHERE id=? AND room_id=?").get(id,room);
    if (!row || (user !== undefined && (row.user_id !== user || row.revision !== revision || row.submitted ||
      Number(row.created_at) < Date.now()-3600000))) return;
    return JSON.parse(String(row.record));
  }

  markSubmitted(id: string) {
    this.db.prepare("UPDATE law_drafts SET submitted=1 WHERE id=?").run(id);
  }

  cachedSpec(key: string) {
    const row = this.db.prepare("SELECT spec FROM law_cache WHERE key=? AND used_at>?").get(key, Date.now()-7*86400000);
    if (!row) return;
    try { return parseLawSpec(JSON.parse(String(row.spec))); } catch { return; }
  }

  cacheSpec(key: string, spec: NonNullable<LawRecord["spec"]>) {
    this.db.prepare("INSERT OR REPLACE INTO law_cache VALUES(?,?,?)").run(key, JSON.stringify(spec), Date.now());
    this.db.exec("DELETE FROM law_cache WHERE key IN (SELECT key FROM law_cache ORDER BY used_at DESC LIMIT -1 OFFSET 512)");
  }

  fault(roomId: number, lawId: string, reason: string) {
    return Number(this.db.prepare("INSERT INTO law_faults(room_id,law_id,reason,at) VALUES(?,?,?,?)")
      .run(roomId,lawId,reason.slice(0,300),Date.now()).lastInsertRowid);
  }

  repaired(fault: number, preset: string) {
    this.db.prepare("UPDATE law_faults SET repair_id=? WHERE rowid=?").run(preset, fault);
  }

  rememberLaw(userId: number, id: string) {
    this.db.prepare("INSERT OR REPLACE INTO law_history VALUES(?,?,?)").run(userId,id,Date.now());
  }

  saveLawPreset(law: LawRecord, userId?: number): string {
    // Identity includes the implementation. An unrelated law with the same title must not replace a voted preset.
    const spec = law.spec ? JSON.stringify(law.spec) : null;
    const existing = this.db.prepare(`SELECT id FROM saved_laws WHERE title=? AND summary=? AND rounds=? AND
      spec IS ? AND effect IS ? AND code=? AND ui_code=? AND css=? AND ui_compiled=? LIMIT 1`)
      .get(law.title,law.summary,law.rounds,spec,law.effect ?? null,law.code,law.uiCode,law.css,law.uiCompiled);
    let id = law.id;
    if (existing) {
      id = String(existing.id);
      this.incrementLawPresetUses(id);
    } else {
      if (this.getLawPreset(id)) id = crypto.randomUUID();
      this.db.prepare(`INSERT INTO saved_laws
        (id,title,summary,drawback,rounds,prompt,effect,spec,code,ui_code,ui_compiled,css,uses,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?)`).run(id,law.title,law.summary,law.drawback || "",law.rounds,law.prompt,
          law.effect ?? null,spec,law.code,law.uiCode,law.uiCompiled,law.css,Date.now());
    }
    if (userId) this.rememberLaw(userId,id);
    return id;
  }

  private mapPreset(row: Record<string, unknown>): SavedLawPreset {
    return {
      id: String(row.id),
      title: String(row.title),
      summary: String(row.summary),
      drawback: String(row.drawback || ""),
      rounds: Number(row.rounds || 3),
      prompt: String(row.prompt),
      spec: row.spec ? parseLawSpec(JSON.parse(String(row.spec))) : undefined,
      effect: isLawEffect(row.effect) ? row.effect : undefined,
      code: String(row.code || ""),
      uiCode: String(row.ui_code || ""),
      uiCompiled: String(row.ui_compiled || ""),
      css: String(row.css || ""),
      uses: Number(row.uses || 1),
      createdAt: Number(row.created_at),
    };
  }

  listLawPresets(user = 0, search = "", filter = "top"): LawLibraryItem[] {
    const words = search.toLowerCase().split(/\s+/).filter(w => w.length > 2).map(w => w.slice(0,5));
    const rows = this.db.prepare(`
      SELECT s.id,s.title,s.summary,s.rounds,s.uses,s.created_at createdAt,
        COALESCE(f.favorite,0) favorite,COALESCE(f.rating,0) myRating,h.at mine,
        COALESCE(ROUND(AVG(r.rating),1),0) rating, COUNT(r.rating) votes
      FROM saved_laws s LEFT JOIN law_feedback r ON r.law_id=s.id
      LEFT JOIN law_feedback f ON f.law_id=s.id AND f.user_id=?
      LEFT JOIN law_history h ON h.law_id=s.id AND h.user_id=?
      WHERE (? != 'mine' OR h.at IS NOT NULL) AND (? != 'favorites' OR f.favorite=1)
      GROUP BY s.id ORDER BY CASE WHEN ?='mine' THEN h.at END DESC, rating DESC, s.uses DESC, s.created_at DESC
      LIMIT 500`).all(user,user,filter,filter,filter);
    const scored = rows.map(row => {
      const text = (row.title + " " + row.summary).toLowerCase();
      const score = words.filter(w => text.includes(w)).length;
      return { row,score };
    });
    return scored.filter(s => !words.length || s.score).sort((a,b) => b.score-a.score).slice(0,48)
      .map(({row}) => ({ ...row, favorite: !!row.favorite, mine: !!row.mine } as unknown as LawLibraryItem));
  }

  feedback(user: number, id: string, rating?: number, favorite?: boolean) {
    if (!this.db.prepare("SELECT 1 FROM saved_laws WHERE id=?").get(id)) throw new GameError("Закон не найден.");
    this.db.prepare(`INSERT INTO law_feedback(law_id,user_id,favorite,rating) VALUES(?,?,?,?)
      ON CONFLICT(law_id,user_id) DO UPDATE SET favorite=COALESCE(?,favorite),rating=COALESCE(excluded.rating,rating)`)
      .run(id,user,Number(favorite ?? false),rating ?? null,favorite === undefined ? null : Number(favorite));
  }

  getLawPreset(id: string): SavedLawPreset | null {
    const row = this.db.prepare("SELECT * FROM saved_laws WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.mapPreset(row) : null;
  }

  incrementLawPresetUses(id: string): void {
    this.db.prepare("UPDATE saved_laws SET uses = uses + 1 WHERE id = ?").run(id);
  }
}
