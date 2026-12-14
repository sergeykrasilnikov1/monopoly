import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertStateInvariants,
  closeLawWorkers,
  createRoomState,
  joinRoom,
  nextLawDeadline,
  transition,
  verifyIsolatedLaw,
  warmLawWorkers,
} from "@govnopoly/engine";
import {
  checkCompatibility,
  describeLaw,
  games,
  localSpec,
  operations,
  parseLawSpec,
  timedGames,
  type GameKind,
  type GameState,
  type LawMemory,
  type LawRecord,
} from "@govnopoly/shared";
import { AppDatabase } from "../db.js";
import { forgetBrokenPatch } from "./custom.js";
import { prepareLaw } from "./generator.js";

function room() {
  let state = createRoomState({ roomId: 1, roomName: "Тест", creatorId: 1, turnTimeout: 0, capacity: 2 });
  state = joinRoom(state, { id: 1, username: "Игрок" });
  state = joinRoom(state, { id: 2, username: "Бот", isBot: true });
  state.phase = "roll";
  state.order = null;
  state.round = 1;
  state.turn = 0;
  return state;
}
function record(input: object): LawRecord {
  const spec = parseLawSpec({ version: 1, ...input });
  return {
    id: "law",
    title: spec.title,
    spec,
    summary: describeLaw(spec),
    prompt: "",
    rounds: spec.rounds,
    drawback: "",
    code: "",
    uiCode: "",
    uiCompiled: "",
    css: "",
    proposerColor: 0,
    createdAt: Date.now(),
    estimatedSeconds: 0,
    storage: {},
  };
}
function action(state: GameState, color: number, payload: Record<string, unknown> = {}) {
  return transition(state, {
    op: "action",
    userId: state.players.find((p) => p.color === color)!.id,
    action: {
      action: "law_action",
      lawId: "law",
      name: state.laws[0].spec?.game?.type === "wheel" ? "spin_wheel" : "play",
      payload: { round: state.round, ...payload },
    },
  });
}
const memory = (state: GameState): LawMemory => state.laws[0].storage;
const types = Object.keys(games) as GameKind[];
describe("Игровые механики", () => {
  it.each(types)("игра %s · выплата, запрет повтора, истечение таймера", async (type) => {
    const state = await transition(room(), { op: "activate", law: record({ game: { type } }) });
    const m = memory(state);
    const actor = m.holder ?? 0;
    const old = state.players[actor].cash;
    const choice = type === "quiz" ? m.question![0] * m.question![1] : type === "market" ? 1 : 0;
    const payload = { choice, target: 1 - actor, bid: 100 };
    await expect(action(state, actor, { ...payload, round: 0 })).rejects.toThrow();
    const next = await action(state, actor, payload);
    await expect(action(next, actor, payload)).rejects.toThrow();
    const updated = memory(next);
    if (type === "bomb") expect(updated.holder).toBe(1 - actor);
    else if (type === "auction") expect(updated.highBid).toBe(100);
    else {
      expect(updated.played?.[actor]).toBe(1);
      expect(next.players[actor].cash - old).toBe(updated.lastResult!.delta);
      if (type === "quiz") expect(updated.lastResult!.delta).toBe(800);
      if (type === "duel")
        expect(next.players[0].cash + next.players[1].cash).toBe(state.players[0].cash + state.players[1].cash);
    }
    if (timedGames.includes(type)) {
      expect(next.turnTimeout).toBe(0);
      updated.deadline = Date.now() - 10;
      const settled = (await transition(next, { op: "gameTimer" }))!;
      expect(memory(settled).closed).toBe(true);
      expect(nextLawDeadline(settled)).toBe(Infinity);
      expect(await transition(settled, { op: "gameTimer" })).toBeNull();
      if (type === "bomb") expect(settled.players[1 - actor].cash - next.players[1 - actor].cash).toBe(-1000);
      if (type === "auction") expect(settled.players[actor].cash - old).toBe(1400);
    }
  });
  it("каждая операция проходит симуляцию с проверкой инвариантов", async () => {
    for (const type of Object.keys(operations)) {
      const event = ["move", "teleport"].includes(type) ? { when: "land", target: "actor" } : {};
      const result = await verifyIsolatedLaw(record({ ops: [{ type, ...event }] }), room());
      expect(result.ok, type + " " + result.error).toBe(true);
    }
  }, 15000);
  it("серии ходов ботов для каждой мини-игры", async () => {
    for (const type of types) {
      let state = await transition(room(), { op: "activate", law: record({ rounds: 2, game: { type } }) });
      for (let step = 0; step < 40 && state.laws.length && state.phase !== "finished"; step++) {
        const bot = await transition(state, { op: "bot" });
        if (bot) state = bot;
        else {
          state.turnTimeout = 30;
          state.turnDeadline = Date.now() / 1000 - 2;
          const next = await transition(state, { op: "timeout" });
          expect(next, type).not.toBeNull();
          state = next!;
        }
        expect(assertStateInvariants(state)).toBeNull();
        expect(state.lawFault).toBeUndefined();
      }
      expect(state.laws, type).toHaveLength(0);
    }
  }, 15000);
  it("применяет точную ставку, соседние порталы и проверяет конфликты", async () => {
    const base = room();
    base.board[1].owner = 1;
    const standard = await transition(base, { op: "activate", law: record({ ops: [{ type: "rent", value: 100 }] }) });
    const spec = localSpec("Удвой аренду на два круга")!;
    expect(spec.rounds).toBe(2);
    const doubled = await transition(base, { op: "activate", law: record(spec) });
    expect(doubled.board[1].rent).toBeGreaterThan(0);
    expect(doubled.board[1].rent).toBe(standard.board[1].rent * 2);
    const portals = localSpec("Соседние порталы")!;
    const [a, b] = memory(await transition(room(), { op: "activate", law: record(portals) })).marks!.adjacentPortal!;
    expect(b - a).toBe(1);
    expect(() => checkCompatibility(spec, [spec])).toThrow(/множител/);
    expect(() => checkCompatibility(portals, [localSpec("портал")!])).toThrow(/перемещения/);
    expect(() => record({ ops: [{ type: "pay", value: 999999 }] })).toThrow();
    expect(() => record({ ops: [{ type: "pay" }], code: "bad" })).toThrow();
    expect(() => record({ game: { type: "duel", rewards: [500, 0] } })).toThrow();
  });
  it("откатывает сбой платного хука и сохраняет другие законы", async () => {
    const base = await transition(room(), { op: "activate", law: record({ game: { type: "wheel" } }) });
    const law = {
      ...record({ game: { type: "slots" } }),
      spec: undefined,
      id: "bad",
      paid: 500,
      code: "return {onAction(name,data,ctx){ctx.me.cash=1; throw new Error('сбой')}}",
    };
    warmLawWorkers();
    try {
      expect((await verifyIsolatedLaw(law, base)).ok).toBe(true);
      const state = await transition(base, { op: "activate", law });
      const next = await transition(state, {
        op: "action",
        userId: 1,
        action: { action: "law_action", lawId: law.id, name: "play", payload: {} },
      });
      expect(next.laws.map((l) => l.id)).toEqual(["law"]);
      expect(next.players[0].cash).toBe(base.players[0].cash + 500);
      expect(next.lawFault?.id).toBe("bad");
    } finally {
      closeLawWorkers();
    }
  });
});
describe("Подготовка законопроектов", () => {
  let db: AppDatabase;
  beforeEach(() => {
    db = new AppDatabase(":memory:");
    for (const name of [
      "LLM_API_URL",
      "LLM_API_KEY",
      "LLM_CLI_CMD",
      "GEMINI_API_KEY",
      "LLM_FAST_MODEL",
      "GEMINI_FAST_MODEL",
    ])
      vi.stubEnv(name, "");
  });
  afterEach(() => {
    db.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const prepare = (prompt: string) => prepareLaw(db, room(), 0, { prompt, revision: 0 }, () => {});
  it("точное попадание в кеш и одноразовый проект", async () => {
    const { preview, record } = await prepare("Удвой аренду на два круга");
    expect(preview.source).toBe("local");
    expect((await prepare("УДВОЙ  аренду на 2 круга")).preview.source).toBe("cache");
    await db.createUser("Тест", "password123");
    db.insertRoom("Тест", 1, room());
    db.saveDraft(1, 1, 1, record);
    expect(db.draft(record.id, 1, 1, 1)?.spec).toEqual(record.spec);
    expect(db.draft(record.id, 1, 2, 1)).toBeUndefined();
    expect(db.draft(record.id, 2, 1, 1)).toBeUndefined();
    expect(db.draft(record.id, 1, 1, 2)).toBeUndefined();
    db.markSubmitted(record.id);
    expect(db.draft(record.id, 1, 1, 1)).toBeUndefined();
    await expect(prepare("Неизвестная идея")).rejects.toThrow(/конструктор/);
  });
  it("уточняет неверный ответ и не подменяет сложный запрос общим правилом", async () => {
    const idea = "Удвой аренду только на два круга";
    expect(localSpec(idea)).toBeNull();
    vi.stubEnv("LLM_API_URL", "https://test.invalid");
    let n = 0;
    const request = vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({ version: 1, rounds: 2, ops: [{ type: "rent", value: ++n === 1 ? 150 : 200 }] }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", request);
    expect((await prepare(idea)).preview.plan.spec?.ops[0].value).toBe(200);
    expect(request).toHaveBeenCalledTimes(2);
    expect(localSpec("Уменьшить налог на 20%")?.ops[0].value).toBe(80);
    expect(localSpec("За дубль 700 рублей")?.ops).toEqual([{ type: "pay", when: "double", target: "actor", value: 700 }]);
    expect(localSpec("Дуэль на 500 ₽ на 4 круга")?.game?.rewards).toEqual([500, -500]);
  });
  it.each([
    ["На два круга бросаем два восьмигранных кубика.", 2, 8],
    ["Бросаем 3d12 на 4 круга", 3, 12],
    ["Кубики с 10 гранями", 2, 10],
  ] as const)("учитывает число и грани кубиков · %s", async (prompt, diceCount, diceSides) => {
    const { record, preview } = await prepare(prompt);
    expect(preview.modelCalls).toBe(0);
    const state = await transition(room(), { op: "activate", law: record });
    expect(state.rules).toMatchObject({ diceCount, diceSides });
  });

  it("сохраняет второе правило вместе с изменением аренды", async () => {
    const prompt = "Удвой аренду на три круга и разреши строить без монополии.";
    const { record } = await prepare(prompt);
    expect(record.spec?.ops).toEqual([
      { type: "rent", value: 200 },
      { type: "freeBuild", value: 1 },
    ]);
    const repeat = await prepare(prompt);
    expect(repeat.preview.source).toBe("cache");
    expect((await transition(room(), { op: "activate", law: repeat.record })).rules.requireMonopolyToBuild).toBe(false);
  });

  it.each([
    [
      "На два круга увеличь аренду на 40%, а налоги снизь на 25%.",
      [
        { type: "rent", value: 1.4 },
        { type: "tax", value: 0.75 },
      ],
      [140, 75],
    ],
    [
      "На 2 круга снизь стоимость строительства филиалов на 30% и разреши по три стройки за ход без монополии.",
      [
        { type: "branch", value: 0.7 },
        { type: "buildPerTurn", value: 3 },
        { type: "freeBuild", value: 1 },
      ],
      [70, 3, 1],
    ],
  ] as const)("исправляет подтверждённые коэффициенты за один запрос · %s", async (prompt, ops, values) => {
    vi.stubEnv("LLM_API_URL", "https://test.invalid");
    const response = { version: 1, rounds: 2, ops };
    expect(() => parseLawSpec(response)).toThrow();
    const request = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] }));
    vi.stubGlobal("fetch", request);
    const { preview } = await prepare(prompt);
    expect(preview.plan.spec?.ops.map((op) => op.value)).toEqual(values);
    expect(preview.modelCalls).toBe(1);
    expect((await prepare(prompt)).preview.modelCalls).toBe(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("отклоняет неверный процент и не кеширует ошибку", async () => {
    vi.stubEnv("LLM_API_URL", "https://test.invalid");
    const prompt = "На 2 круга увеличь аренду на 40%, а налоги снизь на 25%.";
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      const tax = [0.25, 25, 75][calls++];
      const obj = {
        version: 1,
        rounds: 2,
        ops: [
          { type: "rent", value: 140 },
          { type: "tax", value: tax },
        ],
      };
      return Response.json({ choices: [{ message: { content: JSON.stringify(obj) } }] });
    });
    await expect(prepare(prompt)).rejects.toThrow(/75%/);
    expect((await prepare(prompt)).preview.source).toBe("model");
    expect(calls).toBe(3);
  });

  const rename = "Переименуй первую клетку в Маяк на 2 круга";
  const patch = {
    custom: true,
    title: "Маяк",
    summary: "Меняет название первой клетки",
    rounds: 2,
    code: "return {onActivate(ctx){ctx.storage.old=ctx.board[1].title;ctx.board[1].title='Маяк'},onExpire(ctx){ctx.board[1].title=ctx.storage.old}}",
  };
  function mockProvider(...answers: object[]) {
    vi.stubEnv("LLM_API_URL", "https://test.invalid");
    const request = vi.fn(async (_url: string, _options: RequestInit) => {
      const value = answers.length > 1 ? answers.shift() : answers[0];
      return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
    });
    vi.stubGlobal("fetch", request);
    return request;
  }

  it("готовит код одним вызовом, создаёт независимые проекты и сбрасывает кеш после сбоя", async () => {
    const request = mockProvider(patch);
    const first = await prepare(rename);
    expect(first.preview).toMatchObject({ source: "custom", modelCalls: 1 });
    expect(first.preview.plan).not.toHaveProperty("code");
    first.record.storage.used = true;
    const second = await prepare(rename);
    expect(second.preview).toMatchObject({ source: "cache", modelCalls: 0 });
    expect(second.record.id).not.toEqual(first.record.id);
    expect(second.record.storage).toEqual({});
    expect((await transition(room(), { op: "activate", law: second.record })).board[1].title).toBe("Маяк");
    expect(request).toHaveBeenCalledTimes(1);
    forgetBrokenPatch(db, second.record);
    expect((await prepare(rename)).preview.modelCalls).toBe(1);
    await prepareLaw(db, { ...room(), round: 2 }, 0, { prompt: rename, revision: 0 }, () => {});
    await prepareLaw(db, { ...room(), roomId: 2 }, 0, { prompt: rename, revision: 0 }, () => {});
    await prepareLaw(db, room(), 1, { prompt: rename, revision: 0 }, () => {});
    await prepare(rename.toLowerCase());
    expect(request).toHaveBeenCalledTimes(6);
    vi.stubEnv("LLM_API_URL", "");
    await expect(prepare(rename)).rejects.toThrow(/конструктор/);
  });

  it("проверяет кеш на изменившихся данных партии и перегенерирует несовместимый код", async () => {
    const whenRich = { ...patch, code: "return {onActivate(ctx){if(ctx.players[0].cash===101)throw Error('ошибка')}}" };
    mockProvider(whenRich, patch);
    await prepare(rename);
    const state = room();
    state.players[0].cash = 101;
    const fresh = await prepareLaw(db, state, 0, { prompt: rename, revision: 0 }, () => {});
    expect(fresh.preview.source).toBe("custom");
    expect(fresh.record.code).toBe(patch.code);
  });

  it("объединяет одновременные запросы и не запоминает сетевые сбои", async () => {
    const request = mockProvider(patch);
    request.mockRejectedValueOnce(new Error("Обрыв сети"));
    const broken = await Promise.allSettled([prepare(rename), prepare(rename)]);
    expect(broken.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    const [one, two] = await Promise.all([prepare(rename), prepare(rename)]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(one.preview.modelCalls + two.preview.modelCalls).toBe(1);
    expect(one.record.id).not.toBe(two.record.id);
    expect(one.record.storage).not.toBe(two.record.storage);
  });

  it("использует основную модель для кода и передаёт ей ошибку первой попытки", async () => {
    vi.stubEnv("LLM_MODEL", "full");
    vi.stubEnv("LLM_FAST_MODEL", "fast");
    const request = mockProvider({ ...patch, code: "return {broken(" }, patch);
    const result = await prepare(rename);
    expect(result.record.code).toBe(patch.code);
    expect(result.preview.modelCalls).toBe(2);
    const calls = request.mock.calls.map(([, options]) => JSON.parse(String(options.body)));
    expect(calls.map((c) => c.model)).toEqual(["full", "full"]);
    expect(calls[1].messages[1].content).toContain("return {broken(");
    expect((await prepare(rename)).preview.source).toBe("cache");
  });

  it("не принимает код от облегчённой модели и запрашивает реализацию у основной", async () => {
    vi.stubEnv("LLM_MODEL", "full");
    vi.stubEnv("LLM_FAST_MODEL", "fast");
    const request = mockProvider({ ...patch, code: "return {broken(" }, patch);
    const result = await prepare("Пусть первая клетка станет Маяком на 2 круга");
    expect(result.record.code).toBe(patch.code);
    expect(request.mock.calls.map(([, opts]) => JSON.parse(String(opts.body)).model)).toEqual(["fast", "full"]);
  });

  it("не смешивает код с каталогом и проверяет срок нестандартного проекта", async () => {
    mockProvider({ ...patch, ops: [] }, { ...patch, rounds: 1 }, patch);
    await expect(prepare(rename)).rejects.toThrow(/срок/);
    expect((await prepare(rename)).preview.source).toBe("custom");
  });

  it("проверяет общую разовую награду с двумя игроками и разрешает персональные награды", async () => {
    const perPlayer = {
      ...patch,
      uiCode: "return {slot:'banner',Component:({api})=><button onClick={()=>api.lawAction('get',{})}>Взять</button>}",
      code: "return {onAction(n,p,c){if(!c.storage[c.me.id])c.pay(c.me,20);c.storage[c.me.id]=true;return true}}",
    };
    const shared = {
      ...perPlayer,
      code: "return {onAction(n,p,c){if(!c.storage.used)c.pay(c.me,20);c.storage.used=true;return true}}",
    };
    const request = mockProvider(perPlayer, shared, perPlayer);
    const prompt = "Кнопка выдаёт 20 рублей один раз за весь закон";
    const { record, preview } = await prepare(prompt);
    expect(record.code).toBe(shared.code);
    expect(preview.modelCalls).toBe(2);
    expect(String(request.mock.calls[1][1].body)).toContain("общая выплата");
    expect((await prepare(prompt + " каждому игроку")).record.code).toBe(perPlayer.code);
  });

  it("учитывает оба вызова при создании нестандартного закона", async () => {
    vi.stubEnv("LLM_API_URL", "https://test.invalid");
    const answers = [
      { custom: true, title: "Маяк", summary: "Переименовать клетку", rounds: 2 },
      { code: "return {onActivate(ctx){ctx.board[1].title='Маяк'}}" },
    ];
    vi.stubGlobal("fetch", async () =>
      Response.json({ choices: [{ message: { content: JSON.stringify(answers.shift()) } }] }),
    );
    const { preview } = await prepare("Переименуй клетку номер 1 в Маяк на 2 круга");
    expect(preview).toMatchObject({ source: "custom", modelCalls: 2 });
    expect(preview.timing.implementation).toBeDefined();
  });

  it("модель вызывается один раз, кеш повторно проверяет конфликты", async () => {
    vi.stubEnv("LLM_API_URL", "https://test.invalid");
    vi.stubEnv("LLM_FAST_MODEL", "fast");
    const request = vi.fn(async (_url: string, opts: RequestInit) => {
      expect(JSON.parse(String(opts.body)).model).toBe("fast");
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ version: 1, game: { type: "cards" } }) } }],
      });
    });
    vi.stubGlobal("fetch", request);
    const prompt = "Хочу игру с таинственными мастями";
    const { preview, record } = await prepare(prompt);
    expect(preview.source).toBe("model");
    const active = await transition(room(), { op: "activate", law: record });
    await expect(prepareLaw(db, active, 0, { prompt, revision: active.revision }, () => {})).rejects.toThrow(/уже активна/);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
