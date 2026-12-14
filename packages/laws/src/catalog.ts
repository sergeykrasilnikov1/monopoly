export const themes = {
  luxury: "Золото",
  cyber: "Неон",
  chaos: "Хаос",
  matrix: "Матрица",
  ice: "Лёд",
  retro: "Казино",
  magic: "Магия",
};
export type LawTheme = keyof typeof themes;
export const games = {
  wheel: "Колесо фортуны",
  slots: "Игровой автомат",
  duel: "Дуэль",
  scratch: "Лотерейный билет",
  chest: "Сундук сокровищ",
  bomb: "Последний герой",
  market: "Биржа",
  cards: "Карточная рулетка",
  auction: "Аукцион за приз",
  dice: "Битва кубиков",
  mystery: "Ящик с сюрпризом",
  quiz: "Викторина",
};
export type GameKind = keyof typeof games;
export const triggers = {
  activate: "При принятии",
  round: "Каждый круг",
  turn: "В начале хода",
  start: "На старте",
  double: "За дубль",
  land: "При остановке",
  expire: "При завершении",
};
export type Trigger = keyof typeof triggers;
export const targets = { actor: "игрок", all: "все", poor: "беднейший", rich: "богатейший", random: "случайный игрок" };
export type LawTarget = keyof typeof targets;
function range(label: string, min: number, max: number, initial: number, unit = "", event = false) {
  return { label, min, max, initial, unit, event };
}
const ratio = (label: string, initial = 150) => range(label, 0, 300, initial, "%");
const flag = (label: string) => range(label, 1, 1, 1);
const count = (label: string) => range(label, 1, 6, 3);
const cash = (label: string) => range(label, 10, 3000, 500, " ₽", true);
const card = (label: string) => range(label, 1, 3, 1, " шт.", true);

// The generator, editor, rules and conflict checker share these exact units and bounds.
export const operations = {
  rent: ratio("Аренда", 200),
  purchase: ratio("Цена компаний", 75),
  branch: ratio("Строительство", 75),
  branch_sell: ratio("Продажа филиала", 110),
  pawn: ratio("Выплата за залог", 110),
  unpawn: ratio("Выкуп", 80),
  cheap_unpawn: ratio("Льготный выкуп", 80),
  tax: ratio("Налог", 50),
  taxi: ratio("Такси", 50),
  bail: ratio("Залог в тюрьме", 50),
  casino_bet: ratio("Ставка в казино", 50),
  casino_payout: ratio("Приз в казино"),
  loan_debt: ratio("Погашение кредита", 90),
  auction_start: ratio("Старт аукциона", 80),
  diceCount: range("Кубики", 1, 6, 3),
  diceSides: range("Грани кубика", 2, 20, 8),
  reverse: flag("Обратное движение"),
  startBonus: range("За старт", 0, 5000, 3000, " ₽"),
  maxDoubles: range("Лимит дублей", 1, 6, 4),
  prisonMaxTries: count("Попытки выхода"),
  auctionStep: range("Шаг торгов", 10, 1000, 200, " ₽"),
  buildPerTurn: range("Строек за ход", 0, 5, 2),
  maxStars: range("Лимит филиалов", 1, 8, 5),
  freeBuild: flag("Строительство без монополии"),
  unevenBuild: flag("Неравномерная застройка"),
  pawnRounds: range("Срок залога", 1, 30, 10),
  loanInterestPercent: range("Процент банка", 0, 100, 10, "%"),
  loanRounds: range("Срок кредита", 1, 15, 5),
  maxTradesPerTurn: range("Сделок за ход", 0, 8, 3),
  tradeBuilt: flag("Обмен застроенных групп"),
  casinoSides: range("Чисел казино", 2, 20, 10),
  casinoMaxPicks: range("Выбор в казино", 1, 6, 3),
  portal: flag("Пара порталов каждый круг"),
  adjacentPortal: flag("Порталы на соседних клетках"),
  treasure: count("Сундуки на поле · +1 000 ₽"),
  trap: count("Ловушки · −500 ₽"),
  freeze: count("Компании без аренды"),
  marketCrash: range("Колебания цен за бросок", 5, 40, 20, "%"),
  robin: range("От богатейшего к беднейшему за круг", 1, 30, 10, "%"),
  gold: range("Бонус за совпадение себе и беднейшему сопернику", 10, 3000, 500, " ₽"),
  pay: cash("Бонус"),
  fine: cash("Штраф"),
  steal: cash("Забрать у соперника"),
  alliance: cash("Премия игроку и союзнику"),
  dividend: cash("Доход с каждой компании"),
  move: range("Дополнительные шаги", 1, 10, 3, "", true),
  teleport: range("Переход на клетку", 0, 39, 0, "", true),
  jail: card("УДО"),
  shield: card("Защита от аренды"),
  subsidy: card("Субсидия"),
  inspection: card("Проверка"),
  buyback: card("Льготный выкуп карты"),
  veto: card("Жетон вето"),
  lottery: cash("Случайный бонус до"),
  nationalize: range("Возврат незастроенных компаний банку", 1, 2, 1, "", true),
};
export type Op = keyof typeof operations;
export interface LawOp {
  type: Op;
  value: number;
  when?: Trigger;
  target?: LawTarget;
}
export interface MiniGame {
  type: GameKind;
  rewards: number[];
  seconds: number;
}
export interface LawSpec {
  version: 1;
  title: string;
  rounds: number;
  theme: LawTheme;
  ops: LawOp[];
  game?: MiniGame;
}
export interface LawResult {
  seq: number;
  at: number;
  color: number;
  player: string;
  delta: number;
  index: number;
  text: string;
  dice?: number[];
  target?: number;
}
export interface LawMemory {
  played?: Record<string, number>;
  results?: Record<string, LawResult>;
  lastResult?: LawResult;
  marks?: Partial<Record<Op, number[]>>;
  prices?: number[];
  purchaseRate?: number;
  deadline?: number;
  holder?: number;
  highBid?: number;
  leader?: number;
  question?: number[];
  closed?: boolean;
  passAt?: number;
}
export const wheelRewards = [1500, 800, 300, -500, 1000, -300];
export const gameDefaults: Record<GameKind, number[]> = {
  wheel: wheelRewards,
  slots: [1500, 500, -300],
  duel: [500, -500],
  scratch: [800, 300, -200, 1200],
  chest: [1500, 800, 500],
  bomb: [-1000],
  market: [600, -300],
  cards: [900, -400, 600, -200],
  auction: [1500],
  dice: [700, -400],
  mystery: [1200, 600, -300],
  quiz: [800, -200],
};
export const timedGames: GameKind[] = ["bomb", "auction", "quiz"];
export const choiceGames: GameKind[] = ["mystery", "cards", "chest", "scratch"];
export const gameRules: Record<GameKind, string> = {
  wheel: "Вращайте колесо раз за круг.",
  slots: "Три совпадения, пара или промах. Один запуск за круг.",
  duel: "Выберите соперника. Старший кубик получает ставку от проигравшего. Ничья без выплат.",
  scratch: "Сотрите защитный слой. Один билет за круг.",
  chest: "Откройте один сундук за круг.",
  bomb: "Передайте таймер сопернику. При истечении времени или завершении круга владелец платит штраф.",
  market: "Угадайте направление следующего изменения курса раз за круг.",
  cards: "Переверните одну из карт за круг.",
  auction: "Шаг 100 ₽. В конце таймера или круга победитель платит последнюю ставку и получает приз.",
  dice: "Бросьте кубик против банка. Ничья без выплат. Один бросок за круг.",
  mystery: "Выберите один из ящиков за круг.",
  quiz: "Дайте один ответ до конца отсчёта.",
};
