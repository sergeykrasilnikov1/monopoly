import {
  operations,
  games,
  gameDefaults,
  gameRules,
  themes,
  targets,
  triggers,
  timedGames,
  type LawSpec,
  type LawOp,
  type Op,
  type MiniGame,
} from "./catalog.js";

function object(value: unknown, allowed: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.entries(value).some(([key, v]) => v === null || !allowed.includes(key))
  ) {
    throw new Error("Неизвестные поля в описании закона.");
  }
  return value as Record<string, unknown>;
}
function key<T extends object>(table: T, value: unknown): keyof T {
  if (typeof value !== "string" || !Object.hasOwn(table, value))
    throw new Error("Неизвестный параметр закона: " + String(value));
  return value as keyof T;
}
function integer(n: unknown, min: number, max: number, label: string) {
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max)
    throw new Error(`${label} · целое число от ${min} до ${max}.`);
  return n;
}
function parseGame(raw: unknown): MiniGame {
  const obj = object(raw, ["type", "rewards", "seconds"]);
  const type = key(games, obj.type);
  const preset = gameDefaults[type];
  const list = obj.rewards === undefined ? preset : obj.rewards;
  const variable = ["wheel", "scratch", "chest", "cards", "mystery"].includes(type);
  if (!Array.isArray(list) || (variable ? list.length < 2 || list.length > 8 : list.length !== preset.length)) {
    throw new Error("Неверное количество призов для игры «" + games[type] + "».");
  }
  const rewards = list.map((v) => integer(v, -3000, 5000, "Приз"));
  if (type === "bomb" ? rewards[0] >= 0 : !rewards.some((v) => v > 0)) throw new Error("Проверьте знак приза или штрафа.");
  if (type === "duel" && (rewards[0] <= 0 || rewards[1] !== -rewards[0]))
    throw new Error("Ставки дуэли должны быть симметричны.");
  if (["market", "dice", "quiz"].includes(type) && (rewards[0] <= 0 || rewards[1] > 0))
    throw new Error("Укажите награду за победу и штраф за ошибку.");
  if (type === "auction" && rewards[0] < 200) throw new Error("Приз аукциона от 200 ₽.");
  return { type, rewards, seconds: integer(obj.seconds ?? 30, 10, 120, "Таймер") };
}

export function parseLawSpec(input: unknown): LawSpec {
  const raw = object(input, ["version", "title", "theme", "ops", "rounds", "game"]);
  if (raw.version !== 1) throw new Error("Неподдерживаемая версия закона.");
  const game = raw.game === undefined ? undefined : parseGame(raw.game);
  const list = raw.ops === undefined ? [] : raw.ops;
  if (!Array.isArray(list) || list.length > 6 || (!list.length && !game))
    throw new Error("Выберите игру или до шести операций.");
  const used = new Set<Op>();
  const ops = list.map((v): LawOp => {
    const item = object(v, ["type", "value", "when", "target"]);
    const type = key(operations, item.type);
    if (used.has(type)) throw new Error("Повтор операции " + type);
    used.add(type);
    const rule = operations[type];
    const value = integer(item.value ?? rule.initial, rule.min, rule.max, rule.label);
    if (!rule.event) {
      if (item.when !== undefined || item.target !== undefined) throw new Error("У этой операции фиксированное условие.");
      return { type, value };
    }
    const when = key(triggers, item.when ?? "round");
    const target = key(targets, item.target ?? (["round", "activate", "expire"].includes(when) ? "all" : "actor"));
    if (target === "actor" && ["round", "expire"].includes(when)) throw new Error("У события круга нет активного игрока.");
    if (["move", "teleport"].includes(type) && (target !== "actor" || !["land", "turn"].includes(when))) {
      throw new Error("Перемещать можно активного игрока при остановке или в начале хода.");
    }
    return { type, value, when, target };
  });
  const title = raw.title ?? (game ? games[game.type] : operations[ops[0].type].label);
  if (typeof title !== "string" || !title.trim() || title.length > 80) throw new Error("Введите название до 80 символов.");
  const spec: LawSpec = {
    version: 1,
    title: title.trim(),
    theme: key(themes, raw.theme ?? "luxury"),
    rounds: integer(raw.rounds ?? 3, 1, 8, "Круги"),
    ops,
    ...(game ? { game } : {}),
  };
  checkCompatibility(spec, []);
  return spec;
}

export function checkCompatibility(spec: LawSpec, active: LawSpec[]) {
  const totals = new Map<Op, number>();
  let travel = false;
  const interactive = new Set<string>();
  let picks = 0,
    sides = 20;
  for (const law of [...active, spec]) {
    if (law.game) {
      if (interactive.has(law.game.type)) throw new Error("Такая мини-игра уже активна.");
      interactive.add(law.game.type);
    }
    for (const op of law.ops) {
      const { type, value } = op;
      if (["portal", "adjacentPortal", "teleport", "move"].includes(type)) {
        if (travel) throw new Error("Одновременно допускается один способ дополнительного перемещения.");
        travel = true;
      }
      const old = totals.get(type);
      if (type === "casinoSides") sides = value;
      if (type === "casinoMaxPicks") picks = value;
      if (old !== undefined) {
        if (operations[type].unit !== "%" || ["robin", "marketCrash", "loanInterestPercent"].includes(type)) {
          throw new Error("Конфликт правил · " + operations[type].label);
        }
        const product = (old * value) / 100;
        if (!product || product > 300 || product < 10)
          throw new Error("Несовместимые множители · " + operations[type].label);
        totals.set(type, product);
      } else totals.set(type, value);
    }
  }
  if (picks > sides) throw new Error("Выбор чисел больше числа граней казино.");
  return interactive.size > 1 ? "Игры будут доступны по очереди во вкладках." : "Конфликтов с активными правилами нет.";
}

export function describeLaw(spec: LawSpec): string {
  const parts = spec.ops.map(({ type, value, when, target }) => {
    const def = operations[type];
    const effect = def.label + (def.min === def.max ? "" : " · " + value + def.unit);
    return when && target ? triggers[when] + " · " + targets[target] + " · " + effect : effect;
  });
  const g = spec.game;
  if (g) {
    const timer = timedGames.includes(g.type) ? " " + g.seconds + " с." : "";
    parts.push(gameRules[g.type] + timer + " " + g.rewards.map((v) => (v > 0 ? "+" : "") + v + " ₽").join(" / "));
  }
  return parts.join(" • ");
}
