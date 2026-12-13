import { emit } from "./context.js";
import { fmtMoney, type GameState, type LawRecord, type PlayerState } from "@govnopoly/shared";
import { requireCond, type Rng } from "./errors.js";
import { applyPriceHooks, recomputeDerivedState, runSingleLawHook, type EngineCallbacks } from "./laws/hooks.js";
import { addNote, emitFx, resetDeadline, getLivingPlayers, getPlayerByColor, hasModifier, chargePlayer, payPlayer, releaseTile, recordRoll, type ActionContext } from "./core.js";
import { triggerCard } from "./cards.js";

export function buildCallbacks(rng: Rng): EngineCallbacks {
  const callbacks: EngineCallbacks = {
    note: (state, text, kind = "system") => addNote(state, text, kind),
    fx: (state, type, payload) => emitFx(state, type, payload),
    charge: (state, player, amount) => chargePlayer(state, player, amount),
    pay: (state, player, amount) => payPlayer(state, player, amount),
    movePlayer: (state, player, steps, r) => moveForward(state, player, steps, r, callbacks),
    landOnCurrentTile: (state, player, diceSum, r) => land(state, player, diceSum, r, callbacks),
    sendToPrison: (state, player) => sendToPrison(state, player, rng, callbacks),
    finishLanding: (state) => finishLanding(state, rng, callbacks),
    nextTurn: (state, r) => nextTurn(state, r, callbacks),
    resetDeadline: (state) => resetDeadline(state),
  };
  return callbacks;
}

function advanceRound(state: GameState, rng: Rng, callbacks: EngineCallbacks): void {
  state.round = Math.max(state.round, 1) + 1;

  if (!hasModifier(state, "credit_holiday")) {
    for (const tile of state.board) {
      if (tile.pawnRounds > 0) {
        tile.pawnRounds -= 1;
        if (tile.pawnRounds === 0) {
          releaseTile(tile);
          addNote(state, `Срок залога истёк. «${tile.title}» возвращается в банк.`);
        }
      }
    }
  }

  if (state.modifiers.length) {
    const keep = [];
    for (const mod of state.modifiers) {
      mod.rounds -= 1;
      if (mod.rounds > 0) keep.push(mod);
      else addNote(state, `Событие завершено: ${mod.title}.`);
    }
    state.modifiers = keep;
  }

  for (const tile of state.board) {
    if (tile.inspectedRounds > 0) {
      tile.inspectedRounds -= 1;
      if (tile.inspectedRounds === 0) {
        addNote(state, `Проверка завершена: «${tile.title}» снова принимает аренду.`);
      }
    }
  }

  for (const p of state.players) {
    if (p.loan && p.loan.rounds > 0) {
      p.loan.rounds -= 1;
    }
  }

  if (state.laws.length) {
    for (const law of [...state.laws]) {
      runSingleLawHook(state, law, "onRoundEnd", (ctx) => [ctx], null, callbacks, rng);
    }
    const remaining: LawRecord[] = [];
    for (const law of [...state.laws]) {
      law.rounds -= 1;
      if (law.rounds > 0) {
        remaining.push(law);
      } else {
        runSingleLawHook(state, law, "onExpire", (ctx) => [ctx], null, callbacks, rng);
        addNote(state, `Госдума · Закон «${law.title}» утратил силу.`, "law");
      }
    }
    state.laws = remaining;
    if (remaining.length === 0) {
      state.lawData = {};
    }
    recomputeDerivedState(state, callbacks, rng);
  }
}

export function nextTurn(state: GameState, rng: Rng, callbacks: EngineCallbacks): void {
  const living = getLivingPlayers(state).map((p) => p.color).sort((a, b) => a - b);
  if (living.length === 0) {
    state.phase = "finished";
    state.winner = "Ничья";
    state.pending = null;
    state.turnDeadline = null;
    return;
  }
  const current = state.turn;
  const following = living.find((c) => c > current) ?? living[0];
  if (following <= current) {
    advanceRound(state, rng, callbacks);
  }

  const nextPlayer = getPlayerByColor(state, following)!;
  nextPlayer.frozen = false;
  nextPlayer.buildsUsedThisTurn = 0;
  emit({ type: "TURN_ENDED", color: current, nextColor: following });
  state.turn = following;
  state.countDoubles = 0;
  state.countDeals = 0;
  state.pending = null;
  state.trade = null;

  for (const law of [...state.laws]) {
    runSingleLawHook(state, law, "onTurnStart", (ctx) => [nextPlayer, ctx], nextPlayer, callbacks, rng);
  }

  if (state.pending) {
    // A law hook opened an interactive prompt at turn start
    return;
  }

  if (nextPlayer.loan && nextPlayer.loan.rounds <= 0) {
    state.phase = "resolve";
    state.pending = { kind: "loan_repay", amount: nextPlayer.loan.debt };
    resetDeadline(state);
    addNote(state, `Ходит ${nextPlayer.displayName}. Срок кредита истёк — верните банку ${fmtMoney(nextPlayer.loan.debt)} ₽.`);
  } else {
    state.phase = "roll";
    resetDeadline(state);
    addNote(state, `Ходит ${nextPlayer.displayName}.`);
  }
}

export function finishLanding(state: GameState, rng: Rng, callbacks: EngineCallbacks): void {
  state.pending = null;
  if (state.countDoubles > 0 && state.countDoubles < state.rules.maxDoubles) {
    state.phase = "roll";
    resetDeadline(state);
  } else {
    nextTurn(state, rng, callbacks);
  }
}

export function sendToPrison(state: GameState, player: PlayerState, rng: Rng, callbacks: EngineCallbacks): void {
  const prisonPos = state.rules.prisonPos % state.board.length;
  state.rollPath = [...(state.rollPath.length ? state.rollPath : [player.pos]), prisonPos];
  emit({ type: "PLAYER_MOVED", playerId: player.id, path: [player.pos, prisonPos] });
  player.pos = prisonPos;
  player.inPrison = true;
  player.prisonTries = 0;
  state.countDoubles = 0;
  addNote(state, `${player.displayName} отправляется в тюрьму.`);
  emitFx(state, "flash_tile", { pos: prisonPos, color: "#ef4444" });
  nextTurn(state, rng, callbacks);
}

export function moveForward(
  state: GameState,
  player: PlayerState,
  rawSteps: number,
  rng: Rng,
  callbacks: EngineCallbacks,
): void {
  const n = state.board.length;
  const steps = Math.trunc(rawSteps);
  requireCond(Number.isSafeInteger(steps) && Math.abs(steps) <= 1000, "Слишком длинное перемещение.");
  if (steps === 0) return;

  const dir = steps >= 0 ? 1 : -1;
  const absSteps = Math.abs(steps);
  const path = state.rollPath.length ? state.rollPath : [player.pos];

  let cur = player.pos;
  let passedStartCount = 0;
  const startPos = state.rules.startPos % n;

  for (let i = 0; i < absSteps; i++) {
    cur = (cur + dir + n) % n;
    path.push(cur);
    if (cur === startPos && dir === state.rules.moveDirection) {
      passedStartCount += 1;
    }
  }
  state.rollPath = path;
  emit({ type: "PLAYER_MOVED", playerId: player.id, path: [player.pos, ...path.slice(-absSteps)] });
  player.pos = cur;

  for (let lap = 0; lap < passedStartCount; lap++) {
    const bonus = applyPriceHooks(state, "start_bonus", state.rules.startBonus, { player }, callbacks, rng);
    emit({ type: "PASSED_START", playerId: player.id, bonus });
    payPlayer(state, player, bonus);
    if (bonus >= 0) {
      addNote(state, `${player.displayName} получает ${fmtMoney(bonus)} ₽ за круг.`);
    } else {
      addNote(state, `${player.displayName} платит ${fmtMoney(Math.abs(bonus))} ₽ за круг.`);
    }
    for (const law of [...state.laws]) {
      runSingleLawHook(state, law, "onPassStart", (ctx) => [player, ctx], player, callbacks, rng);
    }
  }
}

export function land(
  state: GameState,
  player: PlayerState,
  diceSum: number | null,
  rng: Rng,
  callbacks: EngineCallbacks,
): void {
  recomputeDerivedState(state, callbacks, rng, false, { player, diceSum });
  let tile = state.board[player.pos];
  addNote(state, `${player.displayName} на клетке «${tile.title}».`);

  // Let laws intercept or augment landing
  for (const law of [...state.laws]) {
    const res = runSingleLawHook<unknown>(
      state,
      law,
      "onLand",
      (ctx) => [tile, player, diceSum, ctx],
      player,
      callbacks,
      rng,
    );
    if (res.ran && !res.crashed && res.result === "handled") {
      return;
    }
    if (state.pending || state.phase === "finished") {
      return;
    }
    tile = state.board[player.pos];
  }

  if (tile.kind === "prison") {
    sendToPrison(state, player, rng, callbacks);
    return;
  }

  if (tile.kind === "company" && tile.owner === null) {
    state.phase = "resolve";
    state.pending = { kind: "purchase", cell: tile.pos, amount: tile.purchasePrice };
    resetDeadline(state);
    return;
  }

  if (tile.kind === "company" && tile.owner !== null && tile.owner !== player.color && tile.pawnRounds === 0) {
    if (tile.inspectedRounds > 0) {
      addNote(state, `«${tile.title}» закрыта на проверку Роспотребнадзора — аренда не взимается.`);
      finishLanding(state, rng, callbacks);
      return;
    }
    const owner = getPlayerByColor(state, tile.owner);
    if (!owner || owner.lost) {
      finishLanding(state, rng, callbacks);
      return;
    }
    if (owner.frozen) {
      addNote(state, `Счета ${owner.displayName} заморожены ФССП — аренда не взимается.`);
      finishLanding(state, rng, callbacks);
      return;
    }

    let rentAmount: number;
    if (tile.companyType === "utility") {
      const rollTotal = diceSum ?? (state.dice ? state.dice.reduce((a, b) => a + b, 0) : 0);
      let baseUtil = tile.rent * rollTotal;
      if (hasModifier(state, "rent_surge")) baseUtil = Math.floor((baseUtil * 3) / 2);
      rentAmount = Math.max(0, applyPriceHooks(state, "rent", baseUtil, { tile, player, diceSum: rollTotal }, callbacks, rng));
    } else {
      rentAmount = tile.rent;
    }

    if (rentAmount === 0) {
      addNote(state, `Аренда на «${tile.title}» составляет 0 ₽.`);
      finishLanding(state, rng, callbacks);
      return;
    }
    state.phase = "resolve";
    state.pending = { kind: "rent", cell: tile.pos, amount: rentAmount, ownerColor: owner.color };
    resetDeadline(state);
    return;
  }

  if (tile.kind === "casino") {
    state.phase = "resolve";
    state.pending = { kind: "casino" };
    resetDeadline(state);
    return;
  }

  if (tile.kind === "tax" || tile.kind === "taxi") {
    const base = tile.kind === "tax" ? state.rules.taxAmount : state.rules.taxiAmount;
    const tax = applyPriceHooks(state, tile.kind, base, { tile, player }, callbacks, rng);
    if (tax === 0) {
      finishLanding(state, rng, callbacks);
      return;
    }
    state.phase = "resolve";
    state.pending = { kind: tile.kind, amount: tax };
    resetDeadline(state);
    return;
  }

  if (tile.kind === "chance" && tile.deck) {
    triggerCard(state, player, tile.deck, diceSum, rng, callbacks);
    return;
  }

  finishLanding(state, rng, callbacks);
}

export function roll({ state, action, me, rng, callbacks }: ActionContext): boolean {
  if (action.action === "roll") {
    if (state.phase === "order") {
      const order = state.order!;
      requireCond(order.pending.includes(me.color), "Вы уже бросали кубик в этом раунде.");
      const die = rng.randInt(1, 6);
      recordRoll(state, me.id, [die], []);
      order.rolls[String(me.color)] = die;
      order.pending = order.pending.filter((c) => c !== me.color);
      addNote(state, `${me.displayName} бросает кубик на первый ход: ${die}.`);
      if (order.pending.length > 0) {
        state.turn = order.pending[0];
        resetDeadline(state);
      } else {
        const best = Math.max(...Object.values(order.rolls));
        const winners = order.candidates.filter((c) => order.rolls[String(c)] === best);
        if (winners.length > 1) {
          const names = winners.map((c) => getPlayerByColor(state, c)!.displayName).join(", ");
          addNote(state, `Ничья (${best})! Переброс: ${names}.`);
          state.order = { candidates: winners, pending: [...winners], rolls: {} };
          state.turn = winners[0];
          resetDeadline(state);
        } else {
          const firstColor = winners[0];
          const first = getPlayerByColor(state, firstColor)!;
          state.turn = firstColor;
          state.round = 1;
          state.phase = "roll";
          state.order = null;
          first.buildsUsedThisTurn = 0;
          resetDeadline(state);
          addNote(state, `Партия началась! Первым ходит ${first.displayName} (выпало ${best}).`);
        }
      }
      return true;
    }

    requireCond(state.phase === "roll", "Это действие недоступно на текущем этапе хода.");
    requireCond(!state.trade, "Сначала завершите или отмените сделку.");

    // Allow laws to intercept or override dice roll via beforeRoll
    let customDice: number[] | null = null;
    for (const law of [...state.laws]) {
      const res = runSingleLawHook<unknown>(state, law, "beforeRoll", (ctx) => [me, ctx], me, callbacks, rng);
      if (res.ran && !res.crashed) {
        if (res.result === "handled" || state.pending || state.phase !== "roll") {
          return true;
        }
        if (Array.isArray(res.result) && res.result.length > 0 && res.result.every((v) => typeof v === "number" && Number.isFinite(v))) {
          customDice = res.result.map((v) => Math.trunc(v));
        }
      }
    }

    const dice =
      customDice ??
      Array.from({ length: state.rules.diceCount }, () => rng.randInt(1, state.rules.diceSides));
    const isDouble = dice.length >= 2 && dice.every((d) => d === dice[0]);
    const diceSum = dice.reduce((a, b) => a + b, 0);

    recordRoll(state, me.id, dice, [me.pos]);
    addNote(state, `${me.displayName} бросает кубики: ${dice.join(" и ")}.`);

    for (const law of [...state.laws]) {
      runSingleLawHook(state, law, "afterRoll", (ctx) => [dice, isDouble, me, ctx], me, callbacks, rng);
    }
    if (state.pending || (state.phase as string) !== "roll") {
      return true;
    }

    if (me.inPrison) {
      me.prisonTries += 1;
      if (!isDouble && me.prisonTries < state.rules.prisonMaxTries) {
        addNote(state, `${me.displayName} остаётся в тюрьме (${me.prisonTries}/${state.rules.prisonMaxTries}).`);
        nextTurn(state, rng, callbacks);
        return true;
      }
      if (!isDouble) {
        const fine = Math.max(0, applyPriceHooks(state, "bail", state.rules.bailCost, { player: me }, callbacks, rng));
        if (me.cash >= fine || state.rules.allowNegativeCash) {
          chargePlayer(state, me, fine);
          me.inPrison = false;
          me.prisonTries = 0;
          addNote(state, `${me.displayName} не выбросил дубль, платит штраф ${fmtMoney(fine)} ₽ и выходит из тюрьмы.`);
        } else {
          state.phase = "resolve";
          state.pending = { kind: "prison_fine", amount: fine, diceSum };
          resetDeadline(state);
          addNote(state, `${me.displayName} обязан оплатить штраф ${fmtMoney(fine)} ₽ для выхода из тюрьмы.`);
          return true;
        }
      } else {
        me.inPrison = false;
        me.prisonTries = 0;
        addNote(state, `${me.displayName} выбрасывает дубль и выходит из тюрьмы!`);
      }
    } else if (isDouble) {
      state.countDoubles += 1;
      if (state.countDoubles >= state.rules.maxDoubles) {
        sendToPrison(state, me, rng, callbacks);
        return true;
      }
    } else {
      state.countDoubles = 0;
    }

    moveForward(state, me, diceSum * state.rules.moveDirection, rng, callbacks);
    land(state, me, diceSum, rng, callbacks);
    return true;
  }
  return false;
}
