import { games, operations, type GameKind, type LawOp, type LawSpec, type LawTheme, type Op } from "./catalog.js";
import { parseLawSpec } from "./schema.js";

export const gameThemes: Record<GameKind, LawTheme> = {
  wheel: "luxury",
  slots: "retro",
  duel: "chaos",
  scratch: "luxury",
  chest: "magic",
  bomb: "chaos",
  market: "matrix",
  cards: "retro",
  auction: "cyber",
  dice: "ice",
  mystery: "magic",
  quiz: "cyber",
};
export const gamePatterns: Record<GameKind, RegExp> = {
  wheel: /колес|фортуны|рулетк(?!а карт)/,
  slots: /слот|однорукий|игровой автомат/,
  duel: /дуэл/,
  scratch: /скретч|стираем|лотере|билет/,
  chest: /сундук|ларец/,
  bomb: /бомб|последний герой|горячая картошка/,
  market: /бирж|трейд|курс акци/,
  cards: /карточн.*рулет|переверн.*карт/,
  auction: /аукцион|торги за приз/,
  dice: /битв.*кубик|кубик.*против банк/,
  mystery: /ящик|короб|бокс/,
  quiz: /викторин|квиз/,
};
const words: Record<string, number> = {
  один: 1,
  одна: 1,
  одну: 1,
  два: 2,
  две: 2,
  три: 3,
  четыре: 4,
  пять: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
};
export function normalizeIdea(text: string) {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(
      /(^|\s)(один|одна|одну|два|две|три|четыре|пять|шесть|семь|восемь)(?=[\s.,!?]|$)/g,
      (_, space, word) => space + words[word],
    )
    .replace(/\s+/g, " ")
    .trim();
}
const sidesByName: Record<string, number> = {
  двух: 2,
  трех: 3,
  четырех: 4,
  пяти: 5,
  шести: 6,
  семи: 7,
  восьми: 8,
  девяти: 9,
  десяти: 10,
  двенадцати: 12,
  двадцати: 20,
};
function diceOptions(text: string) {
  const notation = text.match(/(?:^|\s)(\d+)\s*[dд](\d+)(?!\d)/);
  const count = notation?.[1] ?? text.match(/(\d+)\s+(?:[а-я\d-]+гранн[а-я]+ )?кубик/)?.[1];
  const faces = text.match(/([а-я]+|\d+)-?гранн/);
  const sides =
    notation?.[2] ?? text.match(/(\d+)\s*гран(?:ей|ями|и)/)?.[1] ?? (faces && (sidesByName[faces[1]] ?? faces[1]));
  return { count: count == null ? undefined : Number(count), sides: sides == null ? undefined : Number(sides) };
}

export function localSpec(prompt: string): LawSpec | null {
  const text = normalizeIdea(prompt);
  // Unknown qualifiers should go to the model or the editor instead of silently disappearing.
  if (
    /если|кроме|когда|котор|а также|случайно выб|при условии|вместо|только|через|после|не нужно|не добав|запрет|без штраф|без проигрыш|переимен|не меня|при принятии|в конце (?:каждого )?круга|в начале (?:каждого )?хода|защит[а-я]* от аренд|(?:^|\s)удо(?![а-я])|дивиденд|за кажд|субсиди/.test(
      text,
    )
  )
    return null;
  // Leave compound changes with their own amounts or limits to the model.
  if (
    /строи|строй|филиал/.test(text) &&
    (!/без (?:полной )?монопол/.test(text) || /цен|стоим|дешев|скидк|за ход|лимит|застройк/.test(text))
  )
    return null;
  if (/без (?:полной )?монопол/.test(text) && /нельзя|не разреш|отменить право/.test(text)) return null;
  if (/\d[.,]\d+\s*%/.test(text) || (text.match(/\d+\s*%/g)?.length ?? 0) > 1) return null;
  const rounds = Number(text.match(/(\d+)\s*(?:круг|раунд)/)?.[1] ?? 3);
  const seconds = Number(text.match(/(\d+)\s*сек/)?.[1] ?? 30);
  const percent = text.match(/(\d+)\s*%/)?.[1];
  const amount = text.match(/(\d+)\s*(?:₽|руб)/)?.[1];
  const multiplier = text.match(/(?:(?:^|[^а-я])[xх×]\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*раз)/);
  const times = multiplier
    ? Number((multiplier[1] ?? multiplier[2]).replace(",", "."))
    : /утро/.test(text)
      ? 3
      : /удво|вдвое/.test(text)
        ? 2
        : 0;
  const matches = (Object.keys(games) as GameKind[]).filter(
    (g) => gamePatterns[g].test(text) && !(g === "wheel" && gamePatterns.cards.test(text)),
  );
  if (matches.length > 1) return null;
  const game = matches[0];
  let theme: LawTheme = game ? gameThemes[game] : "luxury";
  let title: string = game ? games[game] : "";
  const ops: LawOp[] = [];
  function add(type: Op, value = operations[type].initial, extra = {}) {
    ops.push({ type, value, ...extra });
  }
  if (/портал|черн.*дыр/.test(text)) {
    title ||= "Чёрная дыра";
    theme = "magic";
    add(/сосед|смеж/.test(text) ? "adjacentPortal" : "portal");
  }
  if (/лихорадк|клад|сундук.*клет|сундук.*поле/.test(text)) {
    title = "Золотая лихорадка";
    add("treasure", Number(text.match(/(\d+)\s*сундук/)?.[1] ?? 3));
  }
  if (/робин|богат.*бедн/.test(text)) {
    title ||= "Робин Гуд";
    add("robin", Number(percent ?? 10));
  }
  if (/замороз|ледник/.test(text)) {
    theme = "ice";
    title ||= "Ледниковый период";
    add("freeze", Number(text.match(/(\d+)\s*компан/)?.[1] ?? 3));
  }
  if (/ловуш/.test(text)) {
    theme = "chaos";
    title ||= "Полоса препятствий";
    add("trap");
  }
  if (/крах|волатиль|колебани.*цен/.test(text)) {
    theme = "matrix";
    title = "Биржевой крах";
    add("marketCrash", Number(percent ?? 20));
  }
  const rate = () => {
    const down = /уменьш|сниз|меньше|дешевле|сниж|наполовину|двое ниже/.test(text);
    if (/бесплат|отмен|убер|без налог|нулев/.test(text)) return 0;
    if (times) return Math.round(down ? 100 / times : times * 100);
    if (percent) return /на\s*\d+\s*%/.test(text) ? 100 + Number(percent) * (down ? -1 : 1) : Number(percent);
    return down ? 50 : undefined;
  };
  if (/аренд|рент/.test(text) && /налог|скидк/.test(text)) return null;
  if (/аренд|рент/.test(text) && !ops.some((op) => op.type === "freeze")) {
    const value = rate() ?? 150;
    title ||= value > 100 ? "Взлёт аренды" : "Арендные каникулы";
    add("rent", value);
  }
  if (/скидк|свободный рынок|бесплатн.*компан/.test(text)) {
    title ||= "Свободный рынок";
    add("purchase", /бесплатн/.test(text) ? 0 : 100 - Number(percent ?? 25));
    if (/свободный рынок/.test(text)) {
      add("freeBuild");
      add("buildPerTurn", 2);
    }
  }
  if (/без (?:полной )?монопол/.test(text) && !ops.some((o) => o.type === "freeBuild")) {
    title ||= "Свободная застройка";
    add("freeBuild");
  }
  if (/назад|обратн.*движ|реверс|против часовой/.test(text)) {
    theme = "cyber";
    title ||= "Обратный ход";
    add("reverse");
  }
  if (/налог/.test(text)) {
    title ||= "Налоговая реформа";
    add("tax", rate() ?? 50);
  }
  if (!game && /за дубл|при дубл/.test(text) && !/золот/.test(text)) {
    title ||= "За дубль";
    add(/штраф|забра|платит/.test(text) ? "fine" : "pay", Number(amount ?? 500), { when: "double", target: "actor" });
  } else if (!game && /дубл|кубик|\d+[dд]\d+/.test(text)) {
    const { count, sides } = diceOptions(text);
    if (Number.isNaN(sides) || (text.match(/гранн|\d+[dд]\d+/g)?.length ?? 0) > 1) return null;
    title ||= /золот/.test(text) ? "Золотые кубики" : "Новые кубики";
    if (count !== undefined || sides === undefined) add("diceCount", count ?? 3);
    if (sides !== undefined) add("diceSides", sides);
    if (/золот|дубл|совпаден/.test(text)) add("gold", Number(amount ?? 500));
  }
  if (/за (?:проход|старт)|бонус.*старт/.test(text)) {
    title ||= "Щедрый старт";
    add("startBonus", Number(amount ?? 3000));
  }
  if (!ops.length && !game) return null;
  const play =
    game &&
    !(game === "market" && ops.some((op) => op.type === "marketCrash")) &&
    !(game === "chest" && ops.some((op) => op.type === "treasure"));
  if (/кибер|неон/.test(text)) theme = "cyber";
  else if (/магич|магия/.test(text)) theme = "magic";
  else if (/матриц/.test(text)) theme = "matrix";
  else if (/ретро/.test(text)) theme = "retro";
  else if (/хаос/.test(text)) theme = "chaos";
  else if (/ледян/.test(text)) theme = "ice";
  let rewards = text.match(/[+-]\d{2,4}/g)?.map(Number);
  if (amount && game === "duel") rewards = [Number(amount), -Number(amount)];
  else if (amount && game === "auction") rewards = [Number(amount)];
  else if (amount && game === "bomb") rewards = [-Number(amount)];
  else if (amount && !rewards && !ops.some((o) => ["gold", "pay", "fine", "startBonus"].includes(o.type))) return null;
  if (rewards?.length === 1 && game && !["auction", "bomb"].includes(game)) return null;
  return parseLawSpec({
    version: 1,
    title,
    theme,
    rounds,
    ops,
    game: play
      ? {
          type: game,
          seconds,
          rewards,
        }
      : undefined,
  });
}
