// Opt-in live test. Only synthetic prompts are sent to the configured provider.
import assert from "node:assert/strict";
import {
  applyGameAction,
  defaultRng,
  createRoomState,
  joinRoom,
  closeLawWorkers,
  warmLawWorkers,
  transition,
} from "@govnopoly/engine";
import { AppDatabase } from "../apps/server/dist/db.js";
import { prepareLaw } from "../apps/server/dist/ai/generator.js";
import { hasExternalLlm } from "../apps/server/dist/llm/laws.js";

export const cases = [
  { prompt: "На два круга увеличь аренду на 40%, а налоги снизь на 25%.", rounds: 2, ops: { rent: 140, tax: 75 } },
  {
    prompt:
      "На 3 круга: при принятии выдать всем по 2 карты защиты от аренды, а в конце каждого круга беднейшему игроку по 650 ₽.",
    rounds: 3,
    ops: { shield: [2, "activate", "all"], pay: [650, "round", "poor"] },
  },
  {
    prompt:
      "На четыре круга сделай неоновую викторину на 25 секунд. За правильный ответ 900 рублей, за ошибку штраф 250 рублей.",
    rounds: 4,
    theme: "cyber",
    game: { type: "quiz", seconds: 25, rewards: [900, -250] },
  },
  {
    prompt: "На 2 круга снизь стоимость строительства филиалов на 30% и разреши по три стройки за ход без монополии.",
    rounds: 2,
    ops: { branch: 70, buildPerTurn: 3, freeBuild: 1 },
  },
  {
    prompt: "В начале каждого хода активный игрок получает по 120 ₽ за каждую свою компанию. Закон на 3 круга.",
    rounds: 3,
    ops: { dividend: [120, "turn", "actor"] },
  },
  {
    prompt:
      "На 2 круга сделай ледяное колесо фортуны с четырьмя равновероятными секторами: 1000, 500, 250 и минус 400 рублей.",
    rounds: 2,
    theme: "ice",
    game: { type: "wheel", rewards: [1000, 500, 250, -400] },
  },
  {
    prompt: "На три круга: если выпал дубль, игрок получает 700 ₽ и одну карту УДО. Число кубиков не меняй.",
    rounds: 3,
    ops: { pay: [700, "double", "actor"], jail: [1, "double", "actor"] },
  },
  {
    prompt:
      "На два круга переименуй только клетку №1 в «Северный маяк». Когда закон закончится, верни прежнее название. Больше ничего не меняй.",
    rounds: 2,
    title: "Северный маяк",
    custom: "rename",
  },
  { prompt: "На два круга бросаем два восьмигранных кубика.", rounds: 2, local: true, ops: { diceCount: 2, diceSides: 8 } },
  {
    prompt: "Удвой аренду на три круга и разреши строить без монополии.",
    rounds: 3,
    local: true,
    ops: { rent: 200, freeBuild: 1 },
  },
  {
    prompt: "На 3 круга сделай дуэль за 750 ₽ в стиле ретро.",
    rounds: 3,
    local: true,
    theme: "retro",
    game: { type: "duel", rewards: [750, -750] },
  },
  {
    prompt:
      "На 2 круга: при принятии поменяй местами только названия клеток №1 и №3, оставив цены и владельцев на месте. В конце закона верни названия.",
    rounds: 2,
    custom: "swap",
  },
  {
    prompt:
      "На 2 круга: в конце каждого круга игроки, стоящие на клетках с чётными номерами, получают 135 ₽, остальные не получают ничего.",
    rounds: 2,
    custom: "even",
  },
  {
    prompt:
      "На 2 круга добавь виджет с кнопкой «Привет» в баннер. Действие hello выдаёт нажавшему 321 ₽ только один раз за весь закон. Повторные нажатия игнорируй.",
    rounds: 2,
    custom: "button",
  },
];

export function testRoom() {
  let state = createRoomState({ roomId: 1, roomName: "Тест", creatorId: 1, turnTimeout: 0, capacity: 2 });
  state = joinRoom(state, { id: 1, username: "Игрок" });
  state = joinRoom(state, { id: 2, username: "Бот", isBot: true });
  return { ...state, phase: "roll", order: null, round: 1, turn: 0 };
}

// Resolve a purchase for the last player, crossing a real round boundary.
function endRound(input, cell) {
  const state = structuredClone(input);
  state.turn = 1;
  state.phase = "resolve";
  state.players[1].pos = cell;
  state.pending = { kind: "purchase", cell, amount: state.board[cell].purchasePrice };
  return transition(state, { op: "action", userId: state.players[1].id, action: { action: "buy_company" } });
}

async function checkEffects(live, ops) {
  // Deterministic rolls are only used with built-in, data-only laws.
  assert.ok(live.laws.every((law) => !law.code));
  function roll(state, ...dice) {
    return applyGameAction(state, 1, { action: "roll" }, undefined, { ...defaultRng, randInt: () => dice.shift() });
  }
  if (ops.rent) {
    const state = structuredClone(live);
    state.board[3].owner = 1;
    const rent = roll(state, 1, 2).pending;
    assert.equal(rent?.kind, "rent");
    assert.equal(rent.amount, Math.round(((state.board[3].baseCost / 10) * ops.rent) / 100));
  }
  if (ops.tax) {
    const tax = roll(live, 1, 3).pending;
    assert.equal(tax?.kind, "tax");
    assert.equal(tax.amount, Math.round((live.rules.taxAmount * ops.tax) / 100));
  }
  if (ops.jail) {
    const result = roll(live, 2, 2);
    assert.equal(result.players[0].cash, live.players[0].cash + 700);
    assert.equal(result.players[0].jailCards, live.players[0].jailCards + 1);
    assert.equal(roll(live, 1, 2).players[0].cash, live.players[0].cash);
  }
  if (ops.dividend || ops.shield) {
    const state = structuredClone(live);
    state.players[0].cash = 5000;
    state.board[1].owner = 0;
    state.board[3].owner = 0;
    const result = await endRound(state, 6);
    assert.equal(result.players[0].cash, 5000 + (ops.dividend ? 240 : 650));
  }
  if (ops.branch) assert.equal(live.board[1].branchCost, Math.round((testRoom().board[1].branchCost * ops.branch) / 100));
}

export async function checkLaw(test, state, record) {
  if (test.custom) assert.ok(record.code);
  if (test.custom === "swap") {
    state = structuredClone(state);
    state.board[1].owner = 0;
    state.board[3].owner = 1;
  }
  const live = await transition(state, { op: "activate", law: structuredClone(record) });
  assert.equal(live.laws.length, 1);
  assert.equal(live.lawFault, undefined);
  assert.equal(record.rounds, test.rounds);
  if (test.custom === "button") {
    assert.match(record.uiCompiled, /hello/);
    assert.match(record.uiCode, /Привет/);
    assert.match(record.uiCompiled, /banner/);
    assert.match(record.uiCompiled, /button/i);
    const click = (input, userId = 1) =>
      transition(input, {
        op: "action",
        userId,
        action: { action: "law_action", lawId: record.id, name: "hello", payload: {} },
      });
    const once = await click(live);
    const twice = await click(once);
    for (const result of [once, twice, await click(once, 2)]) {
      assert.equal(result.lawFault, undefined);
      assert.equal(result.players[0].cash, state.players[0].cash + 321);
      assert.equal(result.players[1].cash, state.players[1].cash);
    }
    return;
  }
  if (test.custom === "even") {
    live.players[0].pos = 2;
    const second = await endRound(live, 3);
    assert.equal(second.lawFault, undefined);
    assert.equal(second.players[0].cash, state.players[0].cash + 135);
    assert.equal(second.players[1].cash, state.players[1].cash - live.board[3].purchasePrice);
    second.players[0].pos = 3;
    const expired = await endRound(second, 6);
    assert.equal(expired.players[0].cash, second.players[0].cash);
    assert.equal(expired.players[1].cash, second.players[1].cash - second.board[6].purchasePrice + 135);
    assert.equal(expired.laws.length, 0);
    assert.equal(expired.lawFault, undefined);
    return;
  }
  if (test.title || test.custom === "swap") {
    const titles = state.board.map((t) => t.title);
    const expected = test.title ? titles.with(1, test.title) : titles.with(1, titles[3]).with(3, titles[1]);
    const properties = (room) => room.board.map((t) => [t.owner, t.baseCost, t.purchasePrice]);
    assert.deepEqual(properties(live), properties(state));
    assert.deepEqual(
      live.board.map((t) => t.title),
      expected,
    );
    const restored = await transition(live, { op: "action", userId: 1, action: { action: "repeal_law", lawId: record.id } });
    assert.deepEqual(
      restored.board.map((t) => t.title),
      titles,
    );
    assert.equal(restored.lawFault, undefined);
    assert.deepEqual(properties(restored), properties(state));
    const second = await endRound(live, 6);
    assert.deepEqual(
      second.board.map((t) => t.title),
      expected,
    );
    const expired = await endRound(second, 8);
    assert.equal(expired.laws.length, 0);
    assert.equal(expired.lawFault, undefined);
    assert.deepEqual(
      expired.board.map((t) => t.title),
      titles,
    );
    return;
  }
  const spec = record.spec;
  assert.ok(spec, "Ожидался закон из каталога");
  const ops = Object.fromEntries(spec.ops.map((o) => [o.type, o.when ? [o.value, o.when, o.target] : o.value]));
  assert.deepEqual(ops, test.ops ?? {});
  await checkEffects(live, ops);
  assert.equal(spec.game?.type, test.game?.type);
  if (test.theme) assert.equal(spec.theme, test.theme);
  if (test.game) {
    assert.deepEqual(spec.game.rewards, test.game.rewards);
    if (test.game.seconds) assert.equal(spec.game.seconds, test.game.seconds);
    const q = live.laws[0].storage.question;
    const result = await transition(live, {
      op: "action",
      userId: 1,
      action: {
        action: "law_action",
        lawId: record.id,
        name: test.game.type === "wheel" ? "spin_wheel" : "play",
        payload: { round: 1, target: 1, ...(q ? { choice: q[0] * q[1] } : {}) },
      },
    });
    const delta = result.players[0].cash - live.players[0].cash;
    assert.equal(result.laws[0].storage.lastResult.delta, delta);
    if (q) assert.equal(delta, test.game.rewards[0]);
    else assert.ok(test.game.rewards.includes(delta) || (test.game.type === "duel" && delta === 0));
  }
  if (ops.shield) assert.ok(live.players.every((p) => p.cards.rent_immunity === 2));
  if (ops.freeBuild) assert.equal(live.rules.requireMonopolyToBuild, false);
  for (const rule of ["diceCount", "diceSides", "buildPerTurn"]) if (rule in ops) assert.equal(live.rules[rule], ops[rule]);
}

function median(rows) {
  if (!rows.length) return null;
  const ms = rows.toSorted((a, b) => a - b);
  return (ms[Math.floor((ms.length - 1) / 2)] + ms[Math.floor(ms.length / 2)]) / 2;
}

async function main() {
  if (!hasExternalLlm()) throw new Error("Для живой проверки нужен настроенный провайдер ИИ.");
  const db = new AppDatabase(":memory:");
  const times = [],
    cached = [],
    codeTimes = [],
    catalogTimes = [],
    codeHits = [];
  warmLawWorkers();
  try {
    for (const [index, test] of [...cases.entries()].sort(([, a], [, b]) => Number(!!b.custom) - Number(!!a.custom))) {
      const state = testRoom();
      const run = () => prepareLaw(db, state, 0, { prompt: test.prompt, revision: state.revision }, () => {});
      const start = performance.now();
      try {
        const { preview, record } = await run();
        const { source, timing, modelCalls } = preview;
        const elapsed = Math.round(performance.now() - start);
        assert.equal(source, test.local ? "local" : test.custom ? "custom" : "model");
        await checkLaw(test, state, record);
        const repeat = await run();
        assert.equal(repeat.preview.source, "cache");
        assert.equal(repeat.preview.modelCalls, 0);
        assert.notEqual(repeat.record.id, record.id);
        assert.notEqual(repeat.record.storage, record.storage);
        assert.deepEqual(repeat.record.spec, record.spec);
        assert.equal(repeat.record.code, record.code);
        assert.equal(repeat.record.uiCode, record.uiCode);
        await checkLaw(test, state, repeat.record);
        const hit = repeat.preview.timing.total;
        if (!test.local) {
          times.push(elapsed);
          cached.push(hit);
          (test.custom ? codeTimes : catalogTimes).push(elapsed);
          if (test.custom) codeHits.push(hit);
        }
        console.log(JSON.stringify({ index, source, elapsed, modelCalls, timing, cacheMs: hit, summary: record.summary }));
      } catch (error) {
        process.exitCode = 1;
        console.error(index, Math.round(performance.now() - start), "мс", error.message);
      }
    }
    console.log({
      verifiedAI: times.length,
      medianMs: median(times),
      totalMs: times.reduce((a, b) => a + b, 0),
      codeMedianMs: median(codeTimes),
      codeCacheMedianMs: median(codeHits),
      catalogMedianMs: median(catalogTimes),
      cached: cached.length,
      cacheMedianMs: median(cached),
    });
  } finally {
    closeLawWorkers();
    db.close();
  }
}
if (import.meta.main) await main();
