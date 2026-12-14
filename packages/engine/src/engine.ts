import { ALLOWED_TIMEOUTS, type GameAction, type GameState, type PlayerState } from "@govnopoly/shared";
import { GameError, defaultRng, requireCond, type Rng } from "./errors.js";
import { runSingleLawHook } from "./laws/hooks.js";
import { type ActionContext, nowSec, addNote, resetDeadline, getPlayerByColor, getPlayerById, finishIfNoHumans } from "./core.js";
import { buildCallbacks, nextTurn, finishLanding, roll } from "./turns.js";
import { finalizeMutation } from "./rooms.js";
import { handleBid, handlePurchase } from "./auction.js";
import { respondToTrade, offerTrade } from "./trades.js";
import { handleLoan, handleBankruptcy } from "./loans.js";
import { finalizeLawVote, failLawImplementation, handleLawAction } from "./legislation.js";
import { handleCard, resolveLanding } from "./resolution.js";
import { handleProperty } from "./property.js";

export { addNote, emitFx, finishIfNoHumans } from "./core.js";
export { createRoomState, joinRoom, type CreateRoomParams, type JoinUserParams } from "./rooms.js";
export { checkCanProposeLaw, startLawVote, finalizeLawVote, activateImplementedLaw, failLawImplementation, replaceImplementedLaw } from "./legislation.js";

type ActionHandler = (ctx: ActionContext) => boolean;
type PlayAction = Exclude<GameAction["action"], "chat" | "set_timer" | "set_fast_mode" | "leave" | "add_bot">;

// Each action has one route. The gate runs before any rule mutates the draft.
const commands: Record<PlayAction, { scope: "player" | "turn" | "roll"; run: ActionHandler }> = {
  accept_trade: { scope: "player", run: respondToTrade },
  reject_trade: { scope: "player", run: respondToTrade },
  cancel_trade: { scope: "player", run: respondToTrade },
  bid: { scope: "player", run: handleBid },
  pass_bid: { scope: "player", run: handleBid },
  vote_law: { scope: "player", run: handleLawAction },
  law_action: { scope: "player", run: handleLawAction },
  repeal_law: { scope: "player", run: handleLawAction },
  roll: { scope: "roll", run: roll },
  bail: { scope: "turn", run: handleCard },
  use_jail_card: { scope: "turn", run: handleCard },
  use_rent_immunity: { scope: "turn", run: handleCard },
  take_loan: { scope: "turn", run: handleLoan },
  repay_loan: { scope: "turn", run: handleLoan },
  settle: { scope: "turn", run: ctx => ctx.state.pending?.kind === "loan_repay" ? handleLoan(ctx) : resolveLanding(ctx) },
  buy_company: { scope: "turn", run: handlePurchase },
  start_auction: { scope: "turn", run: handlePurchase },
  casino: { scope: "turn", run: resolveLanding },
  risk_choice: { scope: "turn", run: resolveLanding },
  choose_flight: { scope: "turn", run: resolveLanding },
  choose_swap: { scope: "turn", run: resolveLanding },
  build: { scope: "turn", run: handleProperty },
  sell: { scope: "turn", run: handleProperty },
  pawn: { scope: "turn", run: handleProperty },
  unpawn: { scope: "turn", run: handleProperty },
  use_subsidy: { scope: "turn", run: handleProperty },
  use_cheap_unpawn: { scope: "turn", run: handleProperty },
  use_inspection: { scope: "turn", run: handleProperty },
  deal: { scope: "turn", run: offerTrade },
  bankrupt: { scope: "turn", run: handleBankruptcy },
};

function authorize(state: GameState, me: PlayerState, action: PlayAction): ActionHandler {
  requireCond(state.started && state.phase !== "finished" && !me.lost, "Действие доступно участникам текущей партии.");
  requireCond(Object.hasOwn(commands, action), "Неизвестное действие.");
  const { scope, run } = commands[action];
  if (scope !== "player") {
    requireCond(me.color === state.turn, "Сейчас ход другого игрока.");
    requireCond(state.phase !== "auction", "Сначала завершите аукцион.");
    requireCond(scope === "roll" || state.phase !== "order", "Сначала завершите бросок на первый ход.");
  }
  return run;
}

export function checkCanAddBot(state: GameState, userId: number, expectedRevision?: number) {
  requireCond(expectedRevision === undefined || expectedRevision === state.revision, "Состояние партии обновилось. Повторите действие.");
  requireCond(getPlayerById(state, userId), "Войдите в комнату.");
  requireCond(!state.started, "Ботов можно добавлять только до начала партии.");
  requireCond(state.creatorId === userId, "Добавлять ботов может только создатель комнаты.");
  requireCond(state.players.length < state.capacity, "В комнате нет свободных мест.");
}

export function applyGameAction(
  inputState: GameState,
  userId: number,
  action: GameAction,
  expectedRevision?: number,
  rng: Rng = defaultRng,
): GameState {
  if (action.action === "chat") {
    const me = getPlayerById(inputState, userId);
    if (!me) throw new GameError("Войдите в комнату.");
    const msg = typeof action.message === "string" ? action.message.trim() : "";
    requireCond(msg.length > 0 && msg.length <= 500, "Введите сообщение до 500 символов.");
    const state = {
      ...inputState,
      log: [...inputState.log],
      fx: [],
      version: inputState.version + 1,
      serverTime: nowSec(),
    };
    addNote(state, `${me.displayName}: ${msg}`, "chat", { name: me.displayName, color: me.color });
    return state;
  }

  const state = structuredClone(inputState);
  state.fx = [];
  const callbacks = buildCallbacks(rng);
  const me = getPlayerById(state, userId);
  if (!me) throw new GameError("Войдите в комнату.");

  // Non-revision-blocking actions
  if (action.action === "set_timer") {
    requireCond(state.creatorId === me.id, "Изменять таймер может только создатель комнаты.");
    requireCond(state.phase !== "finished", "Партия уже завершена.");
    requireCond(
      typeof action.timeout === "number" && (ALLOWED_TIMEOUTS as readonly number[]).includes(action.timeout),
      "Выберите допустимое значение таймера.",
    );
    state.turnTimeout = action.timeout;
    resetDeadline(state);
    addNote(
      state,
      action.timeout === 0
        ? `${me.displayName} отключил таймер хода.`
        : `${me.displayName} установил таймер хода: ${action.timeout} сек.`,
    );
    return finalizeMutation(state, false, rng);
  }
  if (action.action === "set_fast_mode") {
    requireCond(state.creatorId === me.id, "Изменять быстрый режим может только создатель комнаты.");
    requireCond(state.phase !== "finished", "Партия уже завершена.");
    requireCond(typeof action.enabled === "boolean", "Некорректный быстрый режим.");
    state.fastMode = action.enabled;
    addNote(state, `${me.displayName} ${state.fastMode ? "включил" : "отключил"} быстрый режим.`);
    return finalizeMutation(state, false, rng);
  }

  if (expectedRevision !== undefined) {
    requireCond(expectedRevision === state.revision, "Состояние партии обновилось. Повторите действие.");
  }

  if (action.action === "leave") {
    requireCond(
      !state.started || state.phase === "finished" || me.lost,
      "Покинуть начатую партию можно после банкротства или завершения игры.",
    );
    if (state.phase === "finished" && !state.finalPlayers) {
      state.finalPlayers = structuredClone(state.players);
    }
    state.players = state.players.filter((p) => p.id !== me.id);
    addNote(state, `${me.displayName} покидает комнату.`);
    if (!state.started) {
      const humansLeft = state.players.some((p) => !p.isBot);
      if (!humansLeft) state.players = [];
    } else {
      finishIfNoHumans(state);
    }
    return finalizeMutation(state, true, rng);
  }

  requireCond(action.action !== "add_bot", "Бот должен войти в комнату.");
  const run = authorize(state, me, action.action);
  requireCond(run({ state, action, me, rng, callbacks }), "Неизвестное действие.");
  return finalizeMutation(state, true, rng);
}

export function enforceTimeout(inputState: GameState, rng: Rng = defaultRng): GameState | null {
  if (!inputState.started || inputState.phase === "finished" || !inputState.turnTimeout) return null;
  if (!inputState.turnDeadline || nowSec() < inputState.turnDeadline) return null;

  const state = structuredClone(inputState);
  state.fx = [];
  const callbacks = buildCallbacks(rng);

  if (state.phase === "order") {
    const actor = getPlayerByColor(state, state.turn);
    if (!actor) return null;
    addNote(state, `Время вышло · автобросок за ${actor.displayName}.`);
    return applyGameAction(state, actor.id, { action: "roll" }, undefined, rng);
  }

  if (state.phase === "auction" && state.pending?.kind === "auction") {
    const bidder = getPlayerByColor(state, state.pending.bidder);
    if (!bidder) return null;
    addNote(state, `Время вышло · ${bidder.displayName} автоматически пасует.`);
    return applyGameAction(state, bidder.id, { action: "pass_bid" }, undefined, rng);
  }

  if (state.trade) {
    const recipient = getPlayerByColor(state, state.trade.to);
    if (!recipient) return null;
    addNote(state, "Время вышло · сделка автоматически отклонена.");
    return applyGameAction(state, recipient.id, { action: "reject_trade" }, undefined, rng);
  }

  const actor = getPlayerByColor(state, state.turn);
  if (!actor) return null;

  if (state.phase === "roll") {
    addNote(state, `Время вышло · автобросок за ${actor.displayName}.`);
    return applyGameAction(state, actor.id, { action: "roll" }, undefined, rng);
  }

  if (state.phase === "resolve" && state.pending) {
    const p = state.pending;
    if (p.kind === "purchase") {
      addNote(state, "Время вышло · компания выставляется на аукцион.");
      return applyGameAction(state, actor.id, { action: "start_auction" }, undefined, rng);
    }
    if (p.kind === "casino") {
      addNote(state, `Время вышло · ${actor.displayName} пропускает казино.`);
      return applyGameAction(state, actor.id, { action: "casino", picks: [] }, undefined, rng);
    }
    if (p.kind === "risk_choice") {
      const choice = actor.cash >= p.safeCost ? "safe" : "risk";
      return applyGameAction(state, actor.id, { action: "risk_choice", choice }, undefined, rng);
    }
    if (p.kind === "flight_choice") {
      const dest = actor.pos !== state.rules.startPos ? state.rules.startPos : (actor.pos + 1) % state.board.length;
      return applyGameAction(state, actor.id, { action: "choose_flight", cell: dest }, undefined, rng);
    }
    if (p.kind === "swap_choice") {
      addNote(state, `Время вышло · ${actor.displayName} пропускает обмен местами.`);
      finishLanding(state, rng, callbacks);
      return finalizeMutation(state, true, rng);
    }
    if (p.kind === "law_vote") {
      addNote(state, "Время голосования истекло · подводим итоги.", "law");
      finalizeLawVote(state);
      return finalizeMutation(state, true, rng);
    }
    if (p.kind === "law_implementing") {
      if (nowSec() - p.startedAt < 210) {
        state.turnDeadline = nowSec() + 15;
        return finalizeMutation(state, false, rng);
      }
      return failLawImplementation(state, "превышено время ожидания генерации", rng);
    }
    if (p.kind === "law_prompt") {
      const law = state.laws.find((l) => l.id === p.ui.lawId);
      if (law) {
        const responder = getPlayerByColor(state, p.ui.actorColor ?? state.turn) ?? actor;
        const res = runSingleLawHook(state, law, "onTimeout", (ctx) => [p.ui, ctx], responder, callbacks, rng);
        if (res.ran && !res.crashed && state.pending?.kind !== "law_prompt") {
          return finalizeMutation(state, true, rng);
        }
      }
      addNote(state, `Время вышло · ${actor.displayName} пропускает действие закона.`);
      finishLanding(state, rng, callbacks);
      return finalizeMutation(state, true, rng);
    }
    // Payment kinds
    if (
      p.kind === "rent" ||
      p.kind === "tax" ||
      p.kind === "taxi" ||
      p.kind === "chance" ||
      p.kind === "prison_fine" ||
      p.kind === "loan_repay"
    ) {
      if (actor.cash >= p.amount || state.rules.allowNegativeCash) {
        addNote(state, `Время вышло · автоматический расчёт за ${actor.displayName}.`);
        return applyGameAction(state, actor.id, { action: "settle" }, undefined, rng);
      }
      addNote(state, `Время вышло и недостаточно средств · банкротство ${actor.displayName}.`);
      return applyGameAction(state, actor.id, { action: "bankrupt" }, undefined, rng);
    }
  }

  addNote(state, "Время вышло · переход хода.");
  nextTurn(state, rng, callbacks);
  return finalizeMutation(state, true, rng);
}
