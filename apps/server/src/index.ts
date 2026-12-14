import { requests } from "@govnopoly/shared/transport";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import Fastify, { type FastifyReply } from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { buildCardGuide } from "@govnopoly/shared";
import { GameError, warmLawWorkers, closeLawWorkers } from "@govnopoly/engine";
import { AppDatabase, SESSION_SECONDS, type DbUser } from "./db.js";
import { RoomHub, type RoomSocket } from "./hub.js";
import { clientState, createRoomUpdate } from "./room-update.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../../..");
dotenv.config({ path: path.join(ROOT_DIR, ".env") });
dotenv.config();
const UPLOADS_DIR = path.join(ROOT_DIR, "uploads");
const WEB_DIST_DIR = path.join(ROOT_DIR, "apps/web/dist");
const SESSION_COOKIE = "govnopoly_session";

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function imageExtension(buf: Buffer) {
  const header = buf.subarray(0, 12).toString("hex");
  if (header.startsWith("89504e470d0a1a0a")) return "png";
  if (header.startsWith("ffd8ff")) return "jpg";
  if (header.startsWith("474946383761") || header.startsWith("474946383961")) return "gif";
  if (header.startsWith("52494646") && header.endsWith("57454250")) return "webp";
  return null;
}

function parse<T>(schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } }, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new GameError("Некорректные параметры запроса.");
  return result.data;
}

export async function createApp(options?: { dbPath?: string }) {
  const db = new AppDatabase(options?.dbPath);
  const hub = new RoomHub(db);

  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  const publicOrigin = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : null;
  app.addHook("onClose", async () => {
    hub.close();
    db.close();
  });

  app.addHook("onRequest", async (req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    const { origin, host } = req.headers;
    if (!origin || (req.method === "GET" && !req.headers.upgrade)) return;
    const allowed = publicOrigin ? origin === publicOrigin : origin === `http://${host}` || origin === `https://${host}`;
    if (!allowed) return reply.code(403).send({ error: "Недопустимый источник запроса." });
  });

  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, { limits: { files: 1, fields: 1, fileSize: 5 * 1024 * 1024 } });
  await app.register(fastifyWebsocket, { options: { maxPayload: 4096 } });

  await app.register(fastifyStatic, {
    root: UPLOADS_DIR,
    prefix: "/uploads/",
    decorateReply: false,
  });

  if (fs.existsSync(WEB_DIST_DIR)) {
    await app.register(fastifyStatic, {
      root: WEB_DIST_DIR,
      prefix: "/",
      decorateReply: true,
    });
  }

  function getAuthUser(cookieHeaderOrMap: Record<string, string | undefined>): DbUser | null {
    return db.getUserBySession(cookieHeaderOrMap[SESSION_COOKIE]);
  }

  const sessionSockets = new Map<string, Set<RoomSocket>>();

  function authenticateSocket(socket: RoomSocket, token: string | undefined) {
    const user = db.getUserBySession(token);
    if (!token || !user) {
      socket.close(4403, "unauthorized");
      return null;
    }
    const sockets = sessionSockets.get(token) ?? new Set<RoomSocket>();
    sessionSockets.set(token, sockets);
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      if (!sockets.size) sessionSockets.delete(token);
    });
    return user;
  }

  function startSession(reply: FastifyReply, user: DbUser) {
    reply.setCookie(SESSION_COOKIE, db.createSession(user.id), {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: publicOrigin ? publicOrigin.startsWith("https:") : "auto",
      maxAge: SESSION_SECONDS,
    });
    return { user: db.toSummary(user) };
  }

  // ---- Auth ----
  app.get("/api/auth/me", async (req) => {
    const user = getAuthUser(req.cookies);
    return { user: user ? db.toSummary(user) : null };
  });

  app.post("/api/auth/register", async (req, reply) => {
    if (!db.consumeQuota("register:" + req.ip, 10)) return reply.code(429).send({ error: "Слишком много регистраций. Повторите через минуту." });
    const { username, password } = parse(requests.credentials, req.body);
    if (username.length < 2 || username.length > 30) {
      return reply.code(400).send({ error: "Имя пользователя: от 2 до 30 символов." });
    }
    if (password.length < 4) {
      return reply.code(400).send({ error: "Пароль должен быть не короче 4 символов." });
    }
    if (Buffer.byteLength(password) > 72) {
      return reply.code(400).send({ error: "Пароль должен занимать не более 72 байт UTF-8." });
    }
    const user = await db.createUser(username, password);
    if (!user) {
      return reply.code(409).send({ error: "Пользователь с таким именем уже существует." });
    }
    return startSession(reply, user);
  });

  app.post("/api/auth/login", async (req, reply) => {
    const { username, password } = parse(requests.credentials, req.body);
    const user = db.findUserByUsername(username);
    if (!user || user.isBot || !(await db.verifyPassword(user, password))) {
      return reply.code(401).send({ error: "Неверное имя пользователя или пароль." });
    }
    return startSession(reply, user);
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      db.deleteSession(token);
      for (const socket of sessionSockets.get(token) ?? []) socket.close(4403, "logout");
    }
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.post("/api/profile", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });

    let fullAnimation: boolean | undefined;
    let avatarUrl: string | undefined;

    if (req.isMultipart()) {
      let avatar: Buffer | undefined;
      for await (const part of req.parts()) {
        if (part.type === "file") {
          if (part.fieldname !== "avatar" || !part.filename) {
            part.file.resume();
            continue;
          }
          avatar = await part.toBuffer();
        } else if (part.fieldname === "fullAnimation") {
          fullAnimation = part.value === "true" || part.value === "1";
        }
      }
      if (avatar) {
        const ext = imageExtension(avatar);
        if (!ext) return reply.code(400).send({ error: "Поддерживаются изображения PNG/JPG/WEBP/GIF." });
        const filename = `${user.id}_${crypto.randomBytes(12).toString("hex")}.${ext}`;
        await fs.promises.writeFile(path.join(UPLOADS_DIR, filename), avatar, { flag: "wx" });
        avatarUrl = `/uploads/${filename}`;
      }
    } else {
      const body = parse(requests.profile, req.body);
      if (typeof body.fullAnimation === "boolean") fullAnimation = body.fullAnimation;
    }

    const updated = db.updateUserProfile(user.id, { avatar: avatarUrl, fullAnimation });
    return { user: updated ? db.toSummary(updated) : null };
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof GameError) return reply.code(409).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    console.error("Request failed", err);
    return reply.code(500).send({ error: "Внутренняя ошибка сервера." });
  });

  // ---- Rooms & Meta ----
  app.get("/api/meta/card-guide", async () => ({ decks: buildCardGuide() }));

  app.get("/api/rooms", async () => ({ rooms: db.listRooms() }));

  app.post("/api/rooms", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const state = hub.createRoom({ ...parse(requests.createRoom, req.body), creator: user });
    return { room: { id: state.roomId, name: state.roomName }, state: clientState(state) };
  });

  app.get("/api/rooms/by-name/:name", async (req, reply) => {
    if (!getAuthUser(req.cookies)) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { name } = parse(requests.roomName, req.params);
    const state = hub.getStateByName(name);
    if (!state) return reply.code(404).send({ error: "Комната не найдена." });
    return { state: clientState(state) };
  });

  app.get("/api/rooms/:id/state", async (req, reply) => {
    if (!getAuthUser(req.cookies)) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room, req.params);
    const state = hub.getState(id);
    if (!state) return reply.code(404).send({ error: "Комната не найдена." });
    return { state: clientState(state) };
  });

  app.post("/api/rooms/:id/action", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room, req.params);
    const { commandId, baseVersion, revision, ...action } = parse(requests.action, req.body);
    const before = Number.isSafeInteger(baseVersion) ? hub.getState(id) : null;
    const state = await hub.handleAction(id, user, action, revision, commandId);
    return before && before.version === baseVersion && state.version > before.version ? { update: createRoomUpdate(before, state) } : { state: clientState(state) };
  });

  app.post("/api/rooms/:id/propose-law", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room, req.params);
    const body = parse(requests.propose, req.body);
    if (!db.consumeQuota("law:" + user.id, 6)) return reply.code(429).send({ error: "Лимит генерации исчерпан. Повторите через минуту." });
    const state = await hub.laws.proposeLaw(id, user, body.prompt, body.revision);
    return { state: clientState(state) };
  });

  app.get("/api/laws/library", async req => {
    const user = getAuthUser(req.cookies);
    const { search, filter } = parse(requests.library, req.query);
    return { presets: db.listLawPresets(user?.id,search,filter) };
  });

  app.post("/api/laws/feedback", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id, rating, favorite } = parse(requests.feedback,req.body);
    db.feedback(user.id,id,rating,favorite);
    return { ok:true };
  });

  app.get("/api/rooms/:id/law-progress", async (req,reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({error:"Войдите в аккаунт."});
    const { id } = parse(requests.room,req.params);
    return { stage:hub.laws.progress(id,user.id) };
  });

  app.post("/api/rooms/:id/preview-law", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room,req.params);
    const body = parse(requests.preview,req.body);
    const simple = !!body.spec || !!body.presetId;
    if (!db.consumeQuota((simple ? "preview:" : "law:") + user.id, simple ? 30 : 6)) {
      return reply.code(429).send({error:"Слишком много запросов. Повторите через минуту."});
    }
    return hub.laws.preview(id,user,body);
  });

  app.post("/api/rooms/:id/submit-law", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room,req.params);
    const { draftId, revision, commandId } = parse(requests.submit,req.body);
    return { state: clientState(await hub.laws.submit(id,user,draftId,revision,commandId)) };
  });

  app.post("/api/rooms/:id/propose-preset", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room, req.params);
    const body = parse(requests.preset, req.body);
    const state = await hub.laws.proposeSavedLawPreset(id, user, body.presetId, body.revision);
    return { state: clientState(state) };
  });

  app.post("/api/rooms/:id/fix-law", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room, req.params);
    const body = parse(requests.fix, req.body);
    if (!db.consumeQuota("law:" + user.id, 6)) return reply.code(429).send({ error: "Лимит генерации исчерпан. Повторите через минуту." });
    const state = await hub.laws.fixActiveLaw(id, user, body.lawId, body.feedback);
    return { state: clientState(state) };
  });

  app.post("/api/rooms/:id/rematch", async (req, reply) => {
    const user = getAuthUser(req.cookies);
    if (!user) return reply.code(401).send({ error: "Войдите в аккаунт." });
    const { id } = parse(requests.room, req.params);
    const rematch = hub.createOrGetRematch(id, user);
    return { room: rematch };
  });

  // ---- WebSockets ----
  app.get("/ws/lobby", { websocket: true }, (socket, req) => {
    const user = authenticateSocket(socket, req.cookies[SESSION_COOKIE]);
    if (user) hub.connectLobbySocket(socket, user);
  });

  app.get("/ws/room/:id", { websocket: true }, async (socket, req) => {
    const user = authenticateSocket(socket, req.cookies[SESSION_COOKIE]);
    if (!user) return;
    try {
      const { id } = parse(requests.room, req.params);
      const { updates } = parse(requests.socket, req.query);
      await hub.connectRoomSocket(id, socket, user, updates === "1");
    } catch (err) {
      socket.send(JSON.stringify({ type: "error", error: err instanceof Error ? err.message : "Ошибка входа." }));
      socket.close(4403, "join_failed");
    }
  });

  // SPA fallback in production
  if (fs.existsSync(WEB_DIST_DIR)) {
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.url.startsWith("/ws/") || req.url.startsWith("/uploads/")) {
        return reply.code(404).send({ error: "Not found" });
      }
      return reply.sendFile("index.html");
    });
  }

  hub.restoreTimers();
  return { app, db, hub };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || "3001");
  const host = process.env.HOST || "0.0.0.0";
  const { app } = await createApp();
  app.addHook("onClose", async () => closeLawWorkers());
  try {
    await app.listen({ port, host });
    warmLawWorkers();
    console.log(`🚀 Govnopoly v2 server listening on http://${host}:${port}`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EADDRINUSE") {
      console.error(
        `❌ Порт ${port} уже занят (возможно, уже запущен \`npm run dev\` или другой экземпляр сервера). Останови его (Ctrl+C) или укажи другой порт: PORT=3002 npm start`,
      );
      process.exit(1);
    }
    throw err;
  }
}
