import { emit } from "./context.js";
import { validLawActionName, validLawPayload, fmtMoney, type GameState, type LawPlan, type LawRecord } from "@govnopoly/shared";
import { GameError, defaultRng, requireCond, type Rng } from "./errors.js";
import { recomputeDerivedState, runSingleLawHook } from "./laws/hooks.js";
import { nowSec, addNote, emitFx, resetDeadline, getLivingPlayers, getPlayerByColor, getPlayerById, chargePlayer, payPlayer, type ActionContext } from "./core.js";
import { buildCallbacks } from "./turns.js";
import { finalizeMutation } from "./rooms.js";

export function checkCanProposeLaw(state: GameState, userId: number): void {
  const me = getPlayerById(state, userId);
  if (!me) throw new GameError("Войдите в комнату.");
  requireCond(state.aiLawsEnabled, "В этой комнате режим ИИ-законов отключён.");
  requireCond(state.started && state.phase === "roll" && !me.lost, "Внести законопроект можно в свой ход до броска кубиков.");
  requireCond(me.color === state.turn, "Сейчас ход другого игрока.");
  requireCond(!state.trade, "Сначала завершите или отмените сделку.");
  requireCond(me.cash >= state.rules.lawCost, `Для внесения законопроекта нужно ${fmtMoney(state.rules.lawCost)} ₽.`);
  const lastRound = state.lawCooldowns[String(me.color)];
  if (lastRound !== undefined && state.round - lastRound < state.rules.lawCooldownRounds) {
    const wait = state.rules.lawCooldownRounds - (state.round - lastRound);
    throw new GameError(`Следующий законопроект можно внести через ${wait} кр.`);
  }
}

export function startLawVote(inputState: GameState, userId: number, plan: LawPlan, rng: Rng = defaultRng): GameState {
  const state = structuredClone(inputState);
  state.fx = [];
  checkCanProposeLaw(state, userId);
  const me = getPlayerById(state, userId)!;
  chargePlayer(state, me, state.rules.lawCost);
  state.lawCooldowns[String(me.color)] = state.round;
  state.phase = "resolve";
  state.pending = {
    kind: "law_vote",
    plan: { ...plan, paid: state.rules.lawCost },
    proposer: me.color,
    votes: { [String(me.color)]: "yes" },
  };
  resetDeadline(state);
  addNote(state, `Госдума · ${me.displayName} вносит законопроект «${plan.title}» (${fmtMoney(state.rules.lawCost)} ₽). Голосование!`, "law");
  return finalizeMutation(state, true, rng);
}

export function finalizeLawVote(state: GameState): void {
  requireCond(state.phase === "resolve" && state.pending?.kind === "law_vote", "Сейчас нет голосования по закону.");
  const pending = state.pending;
  const yes = Object.values(pending.votes).filter((v) => v === "yes").length;
  const no = Object.values(pending.votes).filter((v) => v === "no").length;
  if (yes > no) {
    state.pending = {
      kind: "law_implementing",
      plan: pending.plan,
      proposer: pending.proposer,
      yes,
      no,
      startedAt: nowSec(),
      attempt: 1,
      stage: "Применяем проверенные правила…",
    };
    resetDeadline(state);
    addNote(state, `Госдума · Закон «${pending.plan.title}» одобрен (${yes}:${no}).`, "law");
  } else {
    addNote(state, `Госдума · Закон «${pending.plan.title}» отклонён (${yes}:${no}).`, "law");
    state.pending = null;
    state.phase = "roll";
    resetDeadline(state);
  }
}

export function activateImplementedLaw(
  inputState: GameState,
  law: LawRecord,
  rng: Rng = defaultRng,
): GameState {
  const state = structuredClone(inputState);
  state.fx = [];
  const callbacks = buildCallbacks(rng);

  let yes: number | undefined;
  let no: number | undefined;
  if (state.pending?.kind === "law_implementing") {
    yes = state.pending.yes;
    no = state.pending.no;
    state.pending = null;
    state.phase = "roll";
    resetDeadline(state);
  }

  state.laws.push(law);
  while (state.laws.length > state.rules.maxActiveLaws) {
    const evicted = state.laws.shift()!;
    runSingleLawHook(state, evicted, "onExpire", (ctx) => [ctx], null, callbacks, rng);
    addNote(state, `Госдума · Закон «${evicted.title}» утратил силу (лимит ${state.rules.maxActiveLaws}).`, "law");
  }

  recomputeDerivedState(state, callbacks, rng);
  runSingleLawHook(state, law, "onActivate", (ctx) => [ctx], getPlayerByColor(state, state.turn) ?? null, callbacks, rng);

  if (law.paid !== undefined) requireCond(state.laws.some(l => l.id === law.id), "Закон не прошёл активацию.");
  if (state.laws.some(l => l.id === law.id)) emit({ type: "LAW_ACTIVATED", lawId: law.id });
  const votesStr = yes !== undefined && no !== undefined ? ` (${yes}:${no})` : "";
  addNote(state, `Госдума · Закон «${law.title}» вступил в силу${votesStr} на ${law.rounds} кр.!`, "law");
  emitFx(state, "confetti", { reason: "law_activated", title: law.title });
  emitFx(state, "toast", { title: `⚖️ ${law.title}`, text: law.summary, variant: "violet" });

  return finalizeMutation(state, true, rng);
}

export function failLawImplementation(inputState: GameState, errorText: string, rng: Rng = defaultRng): GameState {
  const state = structuredClone(inputState);
  state.fx = [];
  if (state.pending?.kind !== "law_implementing") return state;
  const proposer = getPlayerByColor(state, state.pending.proposer);
  if (proposer && !proposer.lost) {
    payPlayer(state, proposer, state.pending.plan.paid ?? state.rules.lawCost);
    delete state.lawCooldowns[String(proposer.color)];
  }
  addNote(
    state,
    `Госдума · Не удалось реализовать закон «${state.pending.plan.title}» (${errorText}). ${fmtMoney(state.rules.lawCost)} ₽ возвращены.`,
    "law",
  );
  state.pending = null;
  state.phase = "roll";
  resetDeadline(state);
  return finalizeMutation(state, true, rng);
}

export function replaceImplementedLaw(
  inputState: GameState,
  oldLawId: string,
  newLaw: LawRecord,
  rng: Rng = defaultRng,
): GameState {
  const state = structuredClone(inputState);
  state.fx = [];
  const callbacks = buildCallbacks(rng);
  const oldLaw = state.laws.find((l) => l.id === oldLawId);
  requireCond(oldLaw && state.phase !== "finished", "Закон уже не действует.");
  runSingleLawHook(state, oldLaw, "onExpire", (ctx) => [ctx], null, callbacks, rng);
  state.laws = state.laws.filter((l) => l.id !== oldLawId);
  if (state.pending?.kind === "law_prompt" && state.pending.ui.lawId === oldLawId) {
    state.pending = null;
    state.phase = "roll";
  }
  newLaw = { ...newLaw, rounds: oldLaw.rounds };
  state.laws.push(newLaw);
  recomputeDerivedState(state, callbacks, rng);
  runSingleLawHook(state, newLaw, "onActivate", (ctx) => [ctx], getPlayerByColor(state, state.turn) ?? null, callbacks, rng);
  if (state.laws.some(l => l.id === newLaw.id)) emit({ type: "LAW_ACTIVATED", lawId: newLaw.id });
  addNote(state, `Госдума · Закон «${newLaw.title}» исправлен и обновлён!`, "law");
  emitFx(state, "toast", { title: `🛠 Закон обновлён`, text: newLaw.title });
  return finalizeMutation(state, true, rng);
}

export function handleLawAction({ state, action, me, rng, callbacks }: ActionContext): boolean {
  if (action.action === "vote_law") {
    requireCond(state.phase === "resolve" && state.pending?.kind === "law_vote", "Сейчас нет голосования по закону.");
    const pending = state.pending;
    const key = String(me.color);
    requireCond(!(key in pending.votes), "Вы уже проголосовали.");
    if (action.vote === "veto") {
      requireCond(me.vetoTokens > 0, "У вас не осталось жетонов Вето.");
      me.vetoTokens -= 1;
      addNote(state, `Госдума · ${me.displayName} накладывает ВЕТО на закон «${pending.plan.title}»!`, "law");
      state.pending = null;
      state.phase = "roll";
      resetDeadline(state);
      return true;
    }
    requireCond(action.vote === "yes" || action.vote === "no", "Выберите голос: За, Против или Вето.");
    pending.votes[key] = action.vote;
    addNote(state, `Госдума · ${me.displayName} голосует ${action.vote === "yes" ? "ЗА" : "ПРОТИВ"}.`, "law");
    const livingKeys = getLivingPlayers(state).map((p) => String(p.color));
    if (livingKeys.every((k) => k in pending.votes)) {
      finalizeLawVote(state);
    }
    return true;
  }

  if (action.action === "law_action") {
    requireCond(
      validLawActionName(action.name),
      "Некорректное действие закона.",
    );
    requireCond(
      state.pending?.kind !== "law_vote" && state.pending?.kind !== "law_implementing",
      "Сначала завершите голосование за закон.",
    );
    const prompt = state.pending?.kind === "law_prompt" ? state.pending.ui : null;
    if (prompt) {
      requireCond(me.color === (prompt.actorColor ?? state.turn), "Ожидается ответ другого игрока.");
      requireCond(!action.lawId || action.lawId === prompt.lawId, "Сначала ответьте на запрос активного закона.");
    }
    const payload = action.payload ?? {};
    requireCond(validLawPayload(payload), "Некорректные параметры действия.");
    const lawId = prompt?.lawId ?? action.lawId;
    const law = state.laws.find(law => law.id === lawId);
    requireCond(law, "Активный закон не найден.");
    const result = runSingleLawHook(state, law, "onAction", ctx => [action.name, payload, ctx], me, callbacks, rng);
    if (result.crashed && law.paid !== undefined) return true;
    requireCond(result.ran && !result.crashed && result.result !== false, "Неизвестное действие закона.");
    return true;
  }

  if (action.action === "repeal_law") {
    const idx = state.laws.findIndex((l) => l.id === action.lawId);
    requireCond(idx >= 0, "Закон не найден.");
    const law = state.laws[idx];
    requireCond(
      state.creatorId === me.id || law.proposerColor === me.color,
      "Отменить закон может только его автор или создатель комнаты.",
    );
    runSingleLawHook(state, law, "onExpire", (ctx) => [ctx], me, callbacks, rng);
    state.laws = state.laws.filter((l) => l.id !== law.id);
    if (state.pending?.kind === "law_prompt" && state.pending.ui.lawId === law.id) {
      state.pending = null;
      if (state.phase === "resolve") state.phase = "roll";
    }
    addNote(state, `Госдума · ${me.displayName} отменяет закон «${law.title}».`, "law");
    emitFx(state, "toast", { title: `⚖️ Закон отменён`, text: law.title });
    return true;
  }
  return false;
}
