import { INVENTORY_KEYS, fmtMoney, type GameState, type PlayerState } from "@govnopoly/shared";
import { requireCond, type Rng } from "./errors.js";
import { recomputeDerivedState, type EngineCallbacks } from "./laws/hooks.js";
import { addNote, emitFx, resetDeadline, getLivingPlayers, getPlayerByColor, chargePlayer, payPlayer, releaseTile, finishIfNoHumans, type ActionContext } from "./core.js";
import { nextTurn } from "./turns.js";

function bankruptPlayer(state: GameState, player: PlayerState, rng: Rng, callbacks: EngineCallbacks): void {
  let creditor: PlayerState | null = null;
  if (state.phase === "resolve" && state.pending?.kind === "rent") {
    const tile = state.board[state.pending.cell];
    if (tile && tile.owner !== null && tile.owner !== player.color) {
      const owner = getPlayerByColor(state, tile.owner);
      if (owner && !owner.lost) creditor = owner;
    }
  }

  player.lost = true;
  player.loan = null;

  if (creditor) {
    let liquidated = 0;
    for (const tile of state.board) {
      if (tile.owner === player.color) {
        if (tile.stars > 0) {
          liquidated += tile.stars * tile.branchSellPrice;
          tile.stars = 0;
        }
        tile.owner = creditor.color;
      }
    }
    const transferredCash = Math.max(0, player.cash) + liquidated;
    creditor.cash += transferredCash;
    creditor.jailCards += player.jailCards;
    for (const key of INVENTORY_KEYS) {
      const cnt = player.cards[key] ?? 0;
      if (cnt > 0) {
        creditor.cards[key] = (creditor.cards[key] ?? 0) + cnt;
        player.cards[key] = 0;
      }
    }
    player.cash = 0;
    player.jailCards = 0;
    addNote(
      state,
      `${player.displayName} объявляет о банкротстве. Активы и ${fmtMoney(transferredCash)} ₽ переходят игроку ${creditor.displayName}.`,
    );
  } else {
    for (const key of INVENTORY_KEYS) player.cards[key] = 0;
    player.cash = 0;
    player.jailCards = 0;
    for (const tile of state.board) {
      if (tile.owner === player.color) releaseTile(tile);
    }
    addNote(state, `${player.displayName} объявляет о банкротстве.`);
  }

  recomputeDerivedState(state, callbacks, rng);

  const living = getLivingPlayers(state);
  if (living.length <= 1) {
    const winner = living[0];
    if (!state.finalPlayers) state.finalPlayers = structuredClone(state.players);
    state.phase = "finished";
    state.winner = winner ? winner.displayName : "Ничья";
    state.pending = null;
    state.trade = null;
    state.turnDeadline = null;
    addNote(state, winner ? `Побеждает ${winner.displayName}!` : "Партия завершена.");
    emitFx(state, "confetti", { reason: "winner" });
  } else if (!finishIfNoHumans(state)) {
    nextTurn(state, rng, callbacks);
  }
}

export function handleLoan({ state, action, me }: ActionContext): boolean {
  if (action.action === "take_loan") {
    requireCond(me.loan === null, "У вас уже есть непогашенный кредит.");
    const opt = state.loanOptions.find((o) => o.amount === action.amount);
    requireCond(opt, "Выберите допустимую сумму кредита.");
    payPlayer(state, me, opt.amount);
    me.loan = { principal: opt.amount, debt: opt.debt, rounds: opt.rounds };
    addNote(state, `${me.displayName} берёт кредит ${fmtMoney(opt.amount)} ₽ (к возврату ${fmtMoney(opt.debt)} ₽ за ${opt.rounds} кр.).`);
    return true;
  }

  if (action.action === "repay_loan" || (action.action === "settle" && state.pending?.kind === "loan_repay")) {
    requireCond(me.loan !== null, "У вас нет активного кредита.");
    const debt = me.loan.debt;
    chargePlayer(state, me, debt);
    me.loan = null;
    addNote(state, `${me.displayName} погашает банковский кредит: ${fmtMoney(debt)} ₽.`);
    if (state.phase === "resolve" && state.pending?.kind === "loan_repay") {
      state.pending = null;
      state.phase = "roll";
      resetDeadline(state);
    }
    return true;
  }
  return false;
}

export function handleBankruptcy({ state, action, me, rng, callbacks }: ActionContext): boolean {
  if (action.action === "bankrupt") {
    bankruptPlayer(state, me, rng, callbacks);
    return true;
  }
  return false;
}
