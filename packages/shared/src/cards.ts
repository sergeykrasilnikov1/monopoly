import { fmtMoney } from "./board.js";
import type { DeckName, InventoryCardKey } from "./types.js";

export type CardDefinition =
  | { effect: "cash"; amount: number; title: string; received: string; settled: string }
  | { effect: "progressive_tax"; percent: number; title: string; received: string; settled: string }
  | { effect: "small_business"; amount: number; title: string; received: string }
  | { effect: "repair"; perStar: number; title: string; received: string; settled: string }
  | { effect: "jail_free"; title: string; received: string }
  | { effect: "inventory_card"; card: InventoryCardKey; title: string; received: string }
  | { effect: "mortgage_amnesty"; bonusRounds: number; fallbackCash: number; title: string; received: string }
  | { effect: "collect_all" | "pay_all"; perPlayer: number; title: string; received: string; settled: string }
  | { effect: "move_start" | "move_prison" | "move_oil" | "freeze_rent" | "flight_choice" | "privatization" | "swap_choice"; title: string; received: string }
  | { effect: "global_mod"; mod: "rent_surge" | "black_friday" | "credit_holiday"; rounds: number; modTitle: string; title: string; received: string }
  | { effect: "risk_choice"; safeCost: number; riskAmount: number; title: string; received: string }
  | { effect: "relocation" | "move_back"; steps: number; title: string; received: string };

export const GOSUSLUGI_CARDS: readonly CardDefinition[] = [
  { effect: "cash", amount: 1000, title: "Штраф ГИБДД", received: "пришёл штраф ГИБДД", settled: "оплатил штраф ГИБДД" },
  { effect: "cash", amount: 500, title: "Госпошлина", received: "пришло уведомление об оплате госпошлины", settled: "оплатил госпошлину" },
  { effect: "cash", amount: 1500, title: "Налог на имущество", received: "пришло начисление налога на имущество", settled: "оплатил налог на имущество" },
  { effect: "cash", amount: -1000, title: "Социальная выплата", received: "одобрена социальная выплата", settled: "получил социальную выплату" },
  { effect: "cash", amount: -1500, title: "Налоговый вычет", received: "одобрен налоговый вычет", settled: "получил налоговый вычет" },
  { effect: "progressive_tax", percent: 10, title: "Прогрессивный налог", received: "начислен налог 10% от наличных", settled: "оплатил прогрессивный налог" },
  { effect: "small_business", amount: 1500, title: "Поддержка малого бизнеса", received: "игрок с наименьшим капиталом получает 1 500" },
  { effect: "repair", perStar: 300, title: "Проверка МЧС и капремонт", received: "начислен сбор по 300 за каждый филиал", settled: "оплатил капремонт филиалов" },
  { effect: "jail_free", title: "УДО через Госуслуги", received: "одобрена карточка освобождения из тюрьмы" },
  { effect: "inventory_card", card: "rent_immunity", title: "Налоговые каникулы", received: "получена карточка иммунитета к аренде (1 раз бесплатно)" },
  { effect: "inventory_card", card: "subsidy_branch", title: "Госсубсидия на расширение", received: "получена карточка бесплатной постройки 1 филиала" },
  { effect: "inventory_card", card: "cheap_unpawn", title: "Льготный выкуп", received: "получена карточка выкупа из залога за 30%" },
  { effect: "mortgage_amnesty", bonusRounds: 5, fallbackCash: 500, title: "Налоговая амнистия", received: "срок всех залогов продлён на +5 кругов" },
  { effect: "collect_all", perPlayer: 500, title: "Коллективный иск", received: "каждый игрок переводит по 500", settled: "получил выплату от игроков" },
  { effect: "pay_all", perPlayer: 500, title: "Премия партнёрам", received: "необходимо перевести по 500 каждому игроку", settled: "перевёл премию игрокам" },
  { effect: "move_start", title: "Грант на развитие", received: "переход на Старт и получение бонуса круга" },
];

export const NEWS_CARDS: readonly CardDefinition[] = [
  { effect: "global_mod", mod: "rent_surge", rounds: 1, modTitle: "Ключевая ставка (+50% аренда)", title: "Ключевая ставка вверх", received: "на 1 круг вся аренда на поле увеличена на 50%" },
  { effect: "global_mod", mod: "black_friday", rounds: 1, modTitle: "Чёрная пятница (-25% покупка/выкуп)", title: "Чёрная пятница", received: "на 1 круг покупка компаний и выкуп из залога дешевле на 25%" },
  { effect: "global_mod", mod: "credit_holiday", rounds: 2, modTitle: "Кредитные каникулы (залог заморожен)", title: "Кредитные каникулы", received: "на 2 круга счётчики залога не уменьшаются" },
  { effect: "freeze_rent", title: "Заморозка счетов (ФССП)", received: "счета заморожены: аренда не начисляется до следующего хода" },
  { effect: "inventory_card", card: "inspection", title: "Проверка Роспотребнадзора", received: "получена карточка проверки: можно закрыть чужую компанию на 2 круга" },
  { effect: "flight_choice", title: "Авиабилет", received: "выберите любую клетку на поле для перелёта" },
  { effect: "risk_choice", safeCost: 500, riskAmount: 2000, title: "Рискованная сделка", received: "заплатите 500 или рискните на ±2 000 (кубик 4–6 — выигрыш)" },
  { effect: "privatization", title: "Приватизация", received: "случайная свободная компания выставляется на аукцион от 50% цены" },
  { effect: "swap_choice", title: "Обмен местами", received: "выберите соперника, чтобы поменяться с ним позициями на поле" },
  { effect: "relocation", steps: 20, title: "Релокация", received: "перенос на противоположную сторону поля (+20 клеток)" },
  { effect: "move_oil", title: "Командировка на месторождение", received: "переход к ближайшей нефтегазовой компании" },
  { effect: "move_back", steps: 3, title: "Пересмотр дела", received: "переход на 3 клетки назад" },
  { effect: "move_prison", title: "Повестка в суд", received: "немедленная отправка в тюрьму" },
];

export const DECKS: Record<DeckName, readonly CardDefinition[]> = {
  gosuslugi: GOSUSLUGI_CARDS,
  news: NEWS_CARDS,
};

export const DECK_LABELS: Record<DeckName, string> = {
  gosuslugi: "Госуслуги",
  news: "Срочные новости",
};

export const INVENTORY_KEYS: readonly InventoryCardKey[] = [
  "rent_immunity",
  "subsidy_branch",
  "cheap_unpawn",
  "inspection",
];

export const INVENTORY_CARDS_META = [
  {
    key: "jail_cards" as const,
    source: "player" as const,
    title: "УДО через Госуслуги",
    shortLabel: "🗝 УДО",
    icon: "🗝",
    accent: "#60a5fa",
    desc: "Бесплатный выход из тюрьмы в свой ход. Можно передавать в сделках.",
  },
  {
    key: "rent_immunity" as const,
    source: "cards" as const,
    title: "Налоговые каникулы",
    shortLabel: "🛡 Каникулы",
    icon: "🛡",
    accent: "#34d399",
    desc: "Позволяет 1 раз не платить аренду на чужой клетке.",
  },
  {
    key: "subsidy_branch" as const,
    source: "cards" as const,
    title: "Госсубсидия",
    shortLabel: "🏗 Субсидия",
    icon: "🏗",
    accent: "#fbbf24",
    desc: "Бесплатная постройка 1 филиала (не тратит лимит хода).",
  },
  {
    key: "cheap_unpawn" as const,
    source: "cards" as const,
    title: "Льготный выкуп",
    shortLabel: "🏷 Выкуп 30%",
    icon: "🏷",
    accent: "#a78bfa",
    desc: "Выкуп заложенной компании по льготной цене.",
  },
  {
    key: "inspection" as const,
    source: "cards" as const,
    title: "Роспотребнадзор",
    shortLabel: "⛔ Проверка",
    icon: "⛔",
    accent: "#f87171",
    desc: "Закрывает чужую незаложенную компанию на 2 круга — аренда не взимается.",
  },
] as const;

export function buildCardGuide() {
  const describe = (card: CardDefinition): string => {
    if (card.effect === "cash") {
      const action = card.amount > 0 ? "Заплатите" : "Получите";
      return `${action} ${fmtMoney(Math.abs(card.amount))} ₽.`;
    }
    if (card.effect === "mortgage_amnesty") {
      return `Срок ваших залогов продлевается на ${card.bonusRounds} кругов. Если залогов нет, получите ${fmtMoney(card.fallbackCash)} ₽.`;
    }
    if (card.effect === "jail_free") {
      return "Сохраните карту, чтобы бесплатно выйти из тюрьмы в свой ход.";
    }
    if (card.effect === "privatization") {
      return "Случайная свободная компания выставляется на аукцион за половину цены. Если свободных компаний нет, получите 500 ₽.";
    }
    return card.received[0].toUpperCase() + card.received.slice(1) + ".";
  };

  return (Object.keys(DECKS) as DeckName[]).map((deck) => ({
    key: deck,
    title: DECK_LABELS[deck],
    cards: DECKS[deck].map((card) => ({
      title: card.title,
      description: describe(card),
      inventoryKey:
        card.effect === "jail_free"
          ? "jail_cards"
          : card.effect === "inventory_card"
            ? card.card
            : null,
    })),
  }));
}
