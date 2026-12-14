import { emit } from "./context.js";
import { DECK_LABELS, fmtMoney } from "@govnopoly/shared";
import { GameError, requireCond } from "./errors.js";
import { applyPriceHooks } from "./laws/hooks.js";
import { addNote, emitFx, resetDeadline, getLivingPlayers, getPlayerByColor, chargePlayer, payPlayer, recordRoll, type ActionContext } from "./core.js";
import { finishLanding, moveForward, land } from "./turns.js";

export function handleCard({ state, action, me, rng, callbacks }: ActionContext): boolean {
  if (action.action === "bail") {
    requireCond(state.phase === "roll", "Это действие недоступно на текущем этапе хода.");
    requireCond(me.inPrison, "Игрок не в тюрьме.");
    const cost = Math.max(0, applyPriceHooks(state, "bail", state.rules.bailCost, { player: me }, callbacks, rng));
    chargePlayer(state, me, cost);
    me.inPrison = false;
    me.prisonTries = 0;
    addNote(state, `${me.displayName} выходит из тюрьмы за ${fmtMoney(cost)} ₽.`);
    return true;
  }

  if (action.action === "use_jail_card") {
    requireCond(state.phase === "roll", "Это действие недоступно на текущем этапе хода.");
    requireCond(me.inPrison, "Игрок не в тюрьме.");
    requireCond(me.jailCards > 0, "У вас нет карточки освобождения.");
    me.jailCards -= 1;
    me.inPrison = false;
    me.prisonTries = 0;
    addNote(state, `${me.displayName} использует карточку УДО и выходит из тюрьмы.`);
    return true;
  }

  if (action.action === "use_rent_immunity") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "rent", "Нет активной аренды.");
    requireCond((me.cards.rent_immunity ?? 0) > 0, "У вас нет карточки налоговых каникул.");
    me.cards.rent_immunity -= 1;
    addNote(state, `${me.displayName} использует «Налоговые каникулы» и не платит аренду.`);
    finishLanding(state, rng, callbacks);
    return true;
  }
  return false;
}

export function resolveLanding({ state, action, me, rng, callbacks }: ActionContext): boolean {
  if (action.action === "settle") {
    requireCond(state.phase === "resolve" && state.pending !== null, "Нет активного расчёта.");
    const p = state.pending;

    if (p.kind === "prison_fine") {
      chargePlayer(state, me, p.amount);
      me.inPrison = false;
      me.prisonTries = 0;
      addNote(state, `${me.displayName} оплачивает штраф ${fmtMoney(p.amount)} ₽ и выходит из тюрьмы.`);
      state.pending = null;
      state.rollPath = [me.pos];
      moveForward(state, me, p.diceSum * state.rules.moveDirection, rng, callbacks);
      land(state, me, p.diceSum, rng, callbacks);
      return true;
    }

    if (p.kind === "chance" && (p.effect === "collect_all" || p.effect === "pay_all")) {
      const perPlayer = p.perPlayer ?? 0;
      const others = getLivingPlayers(state).filter((o) => o.color !== me.color);
      let total = 0;
      if (p.effect === "collect_all") {
        for (const o of others) {
          const paid = Math.max(0, Math.min(o.cash, perPlayer));
          if (paid > 0) {
            o.cash -= paid;
            total += paid;
          }
        }
        payPlayer(state, me, total);
      } else {
        total = others.length * perPlayer;
        chargePlayer(state, me, total);
        for (const o of others) payPlayer(state, o, perPlayer);
      }
      addNote(state, `${DECK_LABELS[p.deck]} · ${me.displayName}: ${p.eventSettled} — ${fmtMoney(total)} ₽.`, "event");
      finishLanding(state, rng, callbacks);
      return true;
    }

    if (p.kind === "rent" || p.kind === "tax" || p.kind === "taxi" || p.kind === "chance") {
      const cost = p.amount;
      if (cost >= 0) chargePlayer(state, me, cost);
      else payPlayer(state, me, Math.abs(cost));

      if (p.kind === "rent") {
        emit({ type: "RENT_PAID", playerId: me.id, ownerColor: p.ownerColor, cell: p.cell, amount: cost });
        const owner = getPlayerByColor(state, p.ownerColor);
        if (owner && !owner.lost) payPlayer(state, owner, cost);
      }

      if (p.kind === "chance") {
        addNote(state, `${DECK_LABELS[p.deck]} · ${me.displayName}: ${p.eventSettled} — ${fmtMoney(Math.abs(cost))} ₽.`, "event");
      } else {
        addNote(state, `${me.displayName} ${cost >= 0 ? "платит" : "получает"} ${fmtMoney(Math.abs(cost))} ₽.`);
      }
      finishLanding(state, rng, callbacks);
      return true;
    }

    throw new GameError("Текущая клетка требует другого действия.");
  }

  if (action.action === "casino") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "casino", "Сейчас вы не в казино.");
    const picks = action.picks;
    requireCond(
      Array.isArray(picks) && picks.length <= state.rules.casinoMaxPicks,
      `Выберите до ${state.rules.casinoMaxPicks} разных чисел от 1 до ${state.rules.casinoSides}.`,
    );
    if (picks.length > 0) {
      requireCond(
        picks.every((v) => Number.isInteger(v) && v >= 1 && v <= state.rules.casinoSides) &&
          new Set(picks).size === picks.length,
        `Выберите разные числа от 1 до ${state.rules.casinoSides}.`,
      );
      const bet = Math.max(0, applyPriceHooks(state, "casino_bet", state.rules.casinoBet, { player: me }, callbacks, rng));
      chargePlayer(state, me, bet);
      const die = rng.randInt(1, state.rules.casinoSides);
      const payout = state.casinoPayouts[String(picks.length)] ?? Math.floor(state.rules.casinoPool / picks.length);
      const won = picks.includes(die) ? payout : 0;
      if (won > 0) {
        payPlayer(state, me, won);
        emitFx(state, "confetti", { reason: "casino_win", amount: won });
      }
      addNote(state, `Казино: выпало ${die}. Выплата для ${me.displayName}: ${fmtMoney(won)} ₽.`);
    } else {
      addNote(state, `${me.displayName} пропускает казино.`);
    }
    finishLanding(state, rng, callbacks);
    return true;
  }

  if (action.action === "risk_choice") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "risk_choice", "Нет рискованной сделки.");
    const pending = state.pending;
    requireCond(action.choice === "safe" || action.choice === "risk", "Выберите вариант сделки.");
    if (action.choice === "safe") {
      chargePlayer(state, me, pending.safeCost);
      addNote(state, `${me.displayName} выбирает безопасный вариант и платит ${fmtMoney(pending.safeCost)} ₽.`);
      finishLanding(state, rng, callbacks);
      return true;
    }
    const die = rng.randInt(1, 6);
    recordRoll(state, me.id, [die], []);
    if (die >= 4) {
      payPlayer(state, me, pending.riskAmount);
      addNote(state, `Рискованная сделка: выпало ${die}! ${me.displayName} выигрывает ${fmtMoney(pending.riskAmount)} ₽.`);
      emitFx(state, "confetti", { reason: "risk_win" });
      finishLanding(state, rng, callbacks);
    } else {
      addNote(state, `Рискованная сделка: выпало ${die}. ${me.displayName} должен оплатить ${fmtMoney(pending.riskAmount)} ₽.`);
      state.pending = {
        kind: "chance",
        deck: "news",
        effect: "cash",
        amount: pending.riskAmount,
        eventTitle: "Рискованная сделка не удалась",
        eventReceived: `выпало ${die}`,
        eventSettled: "оплатил проигрыш в рискованной сделке",
      };
      resetDeadline(state);
    }
    return true;
  }

  if (action.action === "choose_flight") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "flight_choice", "Нет авиабилета.");
    const pos = action.cell;
    requireCond(Number.isInteger(pos) && pos >= 0 && pos < state.board.length && pos !== me.pos, "Выберите другую клетку на поле.");
    state.pending = null;
    const n = state.board.length;
    const steps =
      state.rules.moveDirection === 1
        ? (pos - me.pos + n) % n
        : -((me.pos - pos + n) % n);
    state.rollPath = [me.pos];
    addNote(state, `${me.displayName} перелетает на клетку «${state.board[pos].title}».`);
    moveForward(state, me, steps, rng, callbacks);
    land(state, me, null, rng, callbacks);
    return true;
  }

  if (action.action === "choose_swap") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "swap_choice", "Нет обмена местами.");
    requireCond(state.pending.targets.includes(action.target), "Выберите соперника для обмена местами.");
    const target = getPlayerByColor(state, action.target)!;
    state.pending = null;
    const oldPos = me.pos;
    const newPos = target.pos;
    me.pos = newPos;
    target.pos = oldPos;
    state.rollPath = [oldPos, newPos];
    emit({ type: "PLAYER_MOVED", playerId: me.id, path: [oldPos, newPos] });
    emit({ type: "PLAYER_MOVED", playerId: target.id, path: [newPos, oldPos] });
    addNote(state, `${me.displayName} меняется местами с игроком ${target.displayName}.`);
    land(state, me, null, rng, callbacks);
    return true;
  }
  return false;
}
