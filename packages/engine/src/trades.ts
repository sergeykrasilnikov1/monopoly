import { INVENTORY_KEYS, type GameState, type InventoryCardKey, type PlayerState, type TradeTerms } from "@govnopoly/shared";
import { assertInt, requireCond } from "./errors.js";
import { addNote, resetDeadline, getPlayerByColor, type ActionContext } from "./core.js";

function validateTradeTerms(state: GameState, player: PlayerState, raw: {
  cash: number;
  cells: number[];
  jailCards?: number;
  cards?: Partial<Record<InventoryCardKey, number>>;
}): TradeTerms {
  const cash = assertInt(raw.cash);
  const jailCards = assertInt(raw.jailCards ?? 0, 20);
  requireCond(player.cash >= cash, "У участника сделки недостаточно денег.");
  requireCond(player.jailCards >= jailCards, "У участника сделки недостаточно карточек УДО.");
  requireCond(
    Array.isArray(raw.cells) &&
      raw.cells.length <= state.board.length &&
      new Set(raw.cells).size === raw.cells.length &&
      raw.cells.every((pos) => Number.isInteger(pos) && pos >= 0 && pos < state.board.length),
    "Некорректный список компаний.",
  );

  for (const pos of raw.cells) {
    const tile = state.board[pos];
    requireCond(tile.owner === player.color && tile.kind === "company", "В сделку входят только свои компании.");
    if (!state.rules.allowTradeBuiltGroups && tile.group !== null) {
      const hasStarsInGroup = state.groups[tile.group]?.some((mPos) => (state.board[mPos]?.stars ?? 0) > 0);
      requireCond(!hasStarsInGroup, "В сделку входят только компании без филиалов в группе.");
    }
  }

  const cleanCards: Partial<Record<InventoryCardKey, number>> = {};
  const inputCards = raw.cards && typeof raw.cards === "object" ? raw.cards : {};
  for (const [key, qtyRaw] of Object.entries(inputCards)) {
    requireCond((INVENTORY_KEYS as readonly string[]).includes(key), "Некорректный тип карточки.");
    const qty = assertInt(qtyRaw, 20);
    if (qty > 0) {
      const k = key as InventoryCardKey;
      requireCond((player.cards[k] ?? 0) >= qty, "У участника сделки недостаточно карточек.");
      cleanCards[k] = qty;
    }
  }

  return { cash, cells: [...raw.cells], jailCards, cards: cleanCards };
}

export function respondToTrade({ state, action, me }: ActionContext): boolean {
  if (action.action === "accept_trade" || action.action === "reject_trade" || action.action === "cancel_trade") {
    const trade = state.trade;
    requireCond(
      trade && me.color === (action.action === "cancel_trade" ? trade.from : trade.to),
      "Эта сделка вам недоступна.",
    );
    if (action.action === "accept_trade") {
      const sender = getPlayerByColor(state, trade.from)!;
      const receiver = me;
      const give = validateTradeTerms(state, sender, trade.give);
      const take = validateTradeTerms(state, receiver, trade.take);
      for (const [src, dst, terms] of [
        [sender, receiver, give],
        [receiver, sender, take],
      ] as const) {
        src.cash -= terms.cash;
        dst.cash += terms.cash;
        src.jailCards -= terms.jailCards;
        dst.jailCards += terms.jailCards;
        for (const [key, qty] of Object.entries(terms.cards)) {
          if (!qty) continue;
          const k = key as InventoryCardKey;
          src.cards[k] = Math.max(0, (src.cards[k] ?? 0) - qty);
          dst.cards[k] = (dst.cards[k] ?? 0) + qty;
        }
        for (const pos of terms.cells) {
          state.board[pos].owner = dst.color;
        }
      }
    }
    const verb = action.action === "accept_trade" ? "принимает" : action.action === "reject_trade" ? "отклоняет" : "отменяет";
    addNote(state, `${me.displayName} ${verb} сделку.`);
    state.trade = null;
    resetDeadline(state);
    return true;
  }
  return false;
}

export function offerTrade({ state, action, me }: ActionContext): boolean {
  if (action.action === "deal") {
    requireCond(state.phase === "roll", "Сделки доступны до броска кубиков.");
    requireCond(!state.trade, "Сначала завершите текущую сделку.");
    requireCond(state.countDeals < state.rules.maxTradesPerTurn, `За ход можно предложить до ${state.rules.maxTradesPerTurn} сделок.`);
    const target = getPlayerByColor(state, action.target);
    requireCond(target && target.id !== me.id && !target.lost, "Выберите другого участника.");
    const give = validateTradeTerms(state, me, {
      cash: action.giveCash,
      cells: action.giveCells,
      jailCards: action.giveJailCards,
      cards: action.giveCards,
    });
    const take = validateTradeTerms(state, target, {
      cash: action.takeCash,
      cells: action.takeCells,
      jailCards: action.takeJailCards,
      cards: action.takeCards,
    });
    const hasAny = (t: TradeTerms) =>
      t.cash > 0 || t.cells.length > 0 || t.jailCards > 0 || Object.values(t.cards).some((v) => (v ?? 0) > 0);
    requireCond(hasAny(give) || hasAny(take), "Добавьте деньги, компании или карточки.");

    state.trade = { from: me.color, to: target.color, give, take };
    state.countDeals += 1;
    resetDeadline(state);
    addNote(state, `${me.displayName} предлагает сделку игроку ${target.displayName}.`);
    return true;
  }
  return false;
}
