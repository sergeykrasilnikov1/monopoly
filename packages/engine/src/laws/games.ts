import { nowMs } from "../context.js";
import {
  draw,
  choiceGames,
  timedGames,
  type GameState,
  type LawMemory,
  type MiniGame,
  type PlayerState,
} from "@govnopoly/shared";
import { requireCond } from "../errors.js";
import type { LawContext } from "./hooks.js";

export function startGame(ctx: LawContext, game: MiniGame) {
  const m: LawMemory = ctx.storage;
  m.played = {};
  m.results = {};
  m.closed = false;
  delete m.lastResult;
  if (timedGames.includes(game.type)) m.deadline = ctx.now + game.seconds * 1000;
  if (game.type === "quiz") m.question = [ctx.randInt(3, 19), ctx.randInt(2, 18)];
  if (game.type === "market") m.prices = [100];
  if (game.type === "bomb") {
    m.holder = ctx.pick(ctx.living).color;
    m.passAt = ctx.now;
  }
  if (game.type === "auction") {
    delete m.leader;
    m.highBid = 0;
  }
}

function record(
  ctx: LawContext,
  player: PlayerState,
  delta: number,
  text: string,
  index = 0,
  dice?: number[],
  target?: number,
) {
  const m: LawMemory = ctx.storage;
  const result = {
    seq: ctx.state.version + 1,
    at: ctx.now,
    color: player.color,
    player: player.displayName,
    delta,
    text,
    index,
    dice,
    target,
  };
  (m.results ??= {})[player.color] = m.lastResult = result;
  ctx.note(`${ctx.law.title} · ${player.displayName} · ${text} · ${delta > 0 ? "+" : ""}${ctx.fmt(delta)} ₽`);
  if (delta) ctx.fx(delta > 0 ? "confetti" : "shake");
}

function pay(ctx: LawContext, player: PlayerState, amount: number) {
  const before = player.cash;
  if (amount > 0) ctx.pay(player, amount);
  else ctx.charge(player, -amount);
  return player.cash - before;
}

export function settleGame(ctx: LawContext, game: MiniGame) {
  const m: LawMemory = ctx.storage;
  if (m.closed || !m.deadline) return;
  m.closed = true;
  delete m.deadline;
  if (game.type === "bomb") {
    const holder = ctx.living.find((p) => p.color === m.holder);
    if (holder) record(ctx, holder, pay(ctx, holder, game.rewards[0]), "Время вышло");
  }
  if (game.type === "auction") {
    const winner = ctx.living.find((p) => p.color === m.leader);
    const price = m.highBid ?? 0;
    if (winner && winner.cash >= price) {
      ctx.charge(winner, price);
      ctx.pay(winner, game.rewards[0]);
      record(ctx, winner, game.rewards[0] - price, "Ставка " + price + " ₽");
    } else ctx.note("Аукцион закрыт без выкупа.");
  }
}

export function playGame(ctx: LawContext, game: MiniGame, name: string, data: Record<string, unknown>) {
  const m: LawMemory = ctx.storage;
  const { type, rewards } = game;
  const me = ctx.me;
  if (name !== (type === "wheel" ? "spin_wheel" : "play")) return false;
  requireCond(me && !me.lost && !ctx.state.trade && ctx.state.phase === "roll", "Дождитесь завершения хода или сделки.");
  requireCond(!m.closed && (!m.deadline || ctx.now < m.deadline), "Время игры истекло.");
  requireCond(data.round === ctx.state.round || (type === "wheel" && data.round === undefined), "Круг уже сменился.");
  const played = (m.played ??= {});
  requireCond(played[me.color] !== ctx.state.round, "Вы уже играли в этом круге.");
  const opponent = ctx.living.find((p) => p.color === data.target && p.color !== me.color);
  if (type === "bomb") {
    requireCond(m.holder === me.color && opponent && ctx.now >= (m.passAt ?? 0), "Сейчас нельзя передать таймер.");
    m.holder = opponent.color;
    m.passAt = ctx.now + 1200;
    ctx.note(`${me.displayName} передаёт таймер игроку ${opponent.displayName}.`);
    return true;
  }
  if (type === "auction") {
    const bid = (m.highBid ?? 0) + 100;
    requireCond(me.color !== m.leader && me.cash >= bid && bid <= rewards[0] && data.bid === bid, "Ставка недоступна.");
    m.highBid = bid;
    m.leader = me.color;
    ctx.note(`${me.displayName} поднимает ставку до ${bid} ₽.`);
    return true;
  }
  const choice = type === "market" || type === "quiz" || choiceGames.includes(type) ? data.choice : undefined;
  if (choiceGames.includes(type))
    requireCond(
      typeof choice === "number" && Number.isInteger(choice) && choice >= 0 && choice < rewards.length,
      "Выберите приз.",
    );
  if (type === "duel") requireCond(opponent, "Выберите соперника.");
  if (type === "market") requireCond(choice === 1 || choice === -1, "Выберите направление.");
  if (type === "quiz") requireCond(Number.isInteger(choice), "Введите число.");
  const result = draw(game, choice, m.question, ctx.randInt);
  if (result.change) {
    const prices = m.prices!;
    prices.push(Math.max(1, prices.at(-1)! + result.change));
  }
  let delta: number;
  if (type === "duel" && opponent) {
    delta = result.amount < 0 ? -ctx.transfer(me, opponent, -result.amount) : ctx.transfer(opponent, me, result.amount);
    result.text += " · " + opponent.displayName;
  } else delta = pay(ctx, me, result.amount);
  played[me.color] = ctx.state.round;
  record(ctx, me, delta, result.text, result.index, result.dice, type === "duel" ? opponent?.color : undefined);
  return true;
}

export function nextLawDeadline(state: GameState) {
  let due = Infinity;
  for (const law of state.laws) {
    if (!law.spec?.game) continue;
    const m: LawMemory = law.storage;
    if (m.deadline) due = Math.min(due, m.deadline);
    if (
      law.spec.game.type === "bomb" &&
      !m.closed &&
      state.phase === "roll" &&
      !state.trade &&
      state.players.some((p) => p.color === m.holder && (p.isBot || p.lost))
    ) {
      due = Math.min(due, (m.passAt ?? 0) + 1300);
    }
  }
  return due;
}

export function botGameAction(state: GameState, law: GameState["laws"][number], p: PlayerState) {
  const game = law.spec?.game;
  const m: LawMemory = law.storage;
  if (!game || m.closed || m.played?.[p.color] === state.round || (m.deadline && nowMs() >= m.deadline)) return;
  const target = state.players.find((o) => o.color !== p.color && !o.lost);
  if (!target) return;
  const bid = (m.highBid ?? 0) + 100;
  if (game.type === "bomb" && (m.holder !== p.color || (m.passAt ?? 0) > nowMs())) return;
  if (game.type === "auction" && (m.leader === p.color || bid >= game.rewards[0] || p.cash < bid)) return;
  const choice = game.type === "market" ? 1 : game.type === "quiz" && m.question ? m.question[0] * m.question[1] : 0;
  return {
    action: "law_action" as const,
    lawId: law.id,
    name: game.type === "wheel" ? "spin_wheel" : "play",
    payload: {
      round: state.round,
      ...(choiceGames.includes(game.type) || ["market", "quiz"].includes(game.type) ? { choice } : {}),
      ...(game.type === "duel" || game.type === "bomb" ? { target: target.color } : {}),
      ...(game.type === "auction" ? { bid } : {}),
    },
  };
}
