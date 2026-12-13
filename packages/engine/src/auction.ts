import { emit } from "./context.js";
import { fmtMoney, type BoardTile, type GameState, type PlayerState } from "@govnopoly/shared";
import { requireCond, type Rng } from "./errors.js";
import { applyPriceHooks, type EngineCallbacks } from "./laws/hooks.js";
import { addNote, emitFx, resetDeadline, getLivingPlayers, getPlayerByColor, chargePlayer, type ActionContext } from "./core.js";

export function startAuctionForTile(
  state: GameState,
  tile: BoardTile,
  purchaseAmount: number,
  rng: Rng,
  callbacks: EngineCallbacks,
): void {
  const living = getLivingPlayers(state).map((p) => p.color).sort((a, b) => a - b);
  const idx = living.indexOf(state.turn);
  const ordered = idx >= 0 ? [...living.slice(idx + 1), ...living.slice(0, idx + 1)] : living;
  const rawStart = Math.max(state.rules.auctionStep, Math.floor(purchaseAmount * state.rules.auctionStartRatio));
  const startPrice = Math.max(0, applyPriceHooks(state, "auction_start", rawStart, { tile }, callbacks, rng));

  state.phase = "auction";
  state.pending = {
    kind: "auction",
    cell: tile.pos,
    price: startPrice,
    step: state.rules.auctionStep,
    bidder: ordered[0],
    remaining: ordered.slice(1),
    leader: null,
  };
  resetDeadline(state);
  addNote(state, `Аукцион за «${tile.title}» со стартовой ценой ${fmtMoney(startPrice)} ₽.`);
}

function buyTile(state: GameState, player: PlayerState, tile: BoardTile, price: number): void {
  chargePlayer(state, player, price);
  tile.owner = player.color;
  emit({ type: "COMPANY_BOUGHT", playerId: player.id, cell: tile.pos, price });
  addNote(state, `${player.displayName} покупает «${tile.title}» за ${fmtMoney(price)} ₽.`);
  emitFx(state, "flash_tile", { pos: tile.pos, color: "#34d399" });
}

export function handleBid({ state, action, me, callbacks }: ActionContext): boolean {
  if (action.action === "bid" || action.action === "pass_bid") {
    requireCond(state.phase === "auction" && state.pending?.kind === "auction", "Сейчас не идёт аукцион.");
    const auc = state.pending;
    requireCond(me.color === auc.bidder, "Сейчас ставка другого игрока.");
    if (action.action === "bid") {
      requireCond(me.cash >= auc.price, "Недостаточно денег для ставки.");
      if (auc.leader !== null) auc.remaining.push(auc.leader);
      auc.leader = me.color;
      auc.price += auc.step;
    }
    if (auc.remaining.length > 0) {
      auc.bidder = auc.remaining.shift()!;
      resetDeadline(state);
    } else {
      if (auc.leader === null) {
        addNote(state, "Аукцион завершился без ставок.");
      } else {
        const winner = getPlayerByColor(state, auc.leader)!;
        buyTile(state, winner, state.board[auc.cell], Math.max(0, auc.price - auc.step));
      }
      callbacks.finishLanding(state);
    }
    return true;
  }
  return false;
}

export function handlePurchase({ state, action, me, rng, callbacks }: ActionContext): boolean {
  if (action.action === "buy_company") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "purchase", "Нет доступной покупки.");
    buyTile(state, me, state.board[state.pending.cell], state.pending.amount);
    callbacks.finishLanding(state);
    return true;
  }

  if (action.action === "start_auction") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "purchase", "Нет компании для аукциона.");
    startAuctionForTile(state, state.board[state.pending.cell], state.pending.amount, rng, callbacks);
    return true;
  }
  return false;
}
