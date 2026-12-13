import { eventCheckpoint } from "./context.js";
import { botGameAction } from "./laws/games.js";
import type { BoardTile, GameState, PlayerState, TradeTerms } from "@govnopoly/shared";
import { applyGameAction as runAction, finishIfNoHumans } from "./engine.js";
import { GameError, defaultRng, type Rng } from "./errors.js";
import { runSingleLawHook, type EngineCallbacks } from "./laws/hooks.js";

// A bot can try several actions before one succeeds. Do not publish discarded attempts.
function applyGameAction(...args: Parameters<typeof runAction>) {
  const rollbackEvents = eventCheckpoint();
  try {
    return runAction(...args);
  } catch (error) {
    rollbackEvents();
    throw error;
  }
}

export const BOT_NAMES = [
  "Бот Валера",
  "Бот Зина",
  "Бот Гоша",
  "Бот Клара",
  "Бот Семён",
  "Бот Люся",
] as const;

export function stateNeedsBot(state: GameState): boolean {
  if (!state.started || state.phase === "finished") return false;
  const hasBots = state.players.some((p) => p.isBot && !p.lost);
  if (!hasBots) return false;
  if (!state.players.some((p) => !p.isBot && !p.lost)) return true;

  if (state.pending?.kind === "law_implementing") return false;

  if (state.pending?.kind === "law_vote") {
    const votes = state.pending.votes;
    return state.players.some((p) => !p.lost && p.isBot && !(String(p.color) in votes));
  }

  if (state.pending?.kind === "law_prompt") {
    const actorColor = state.pending.ui.actorColor;
    if (actorColor !== null && actorColor !== undefined) {
      const target = state.players.find((p) => p.color === actorColor);
      return Boolean(target && !target.lost && target.isBot);
    }
    const cur = state.players.find((p) => p.color === state.turn);
    return Boolean(cur && !cur.lost && cur.isBot);
  }

  if (state.phase === "auction" && state.pending?.kind === "auction") {
    const bidderColor = state.pending.bidder;
    const bidder = state.players.find((p) => p.color === bidderColor);
    return Boolean(bidder && !bidder.lost && bidder.isBot);
  }

  if (state.trade) {
    const recipient = state.players.find((p) => p.color === state.trade!.to);
    return Boolean(recipient && !recipient.lost && recipient.isBot);
  }

  const current = state.players.find((p) => p.color === state.turn);
  return Boolean(current && !current.lost && current.isBot);
}

function evalTradeTerms(state: GameState, terms: TradeTerms): number {
  let val = terms.cash;
  for (const pos of terms.cells) {
    const tile = state.board[pos];
    if (!tile) continue;
    val += Math.floor(tile.purchasePrice * (tile.pawnRounds > 0 ? 0.6 : 1.1));
  }
  val += terms.jailCards * 900;
  val += Object.values(terms.cards).reduce((s, n) => s + (n ?? 0), 0) * 700;
  return val;
}

function raiseCashForBot(state: GameState, botId: number, targetAmount: number, rng: Rng): GameState {
  let cur = state;
  const getBot = () => cur.players.find((p) => p.id === botId)!;

  // 1. Bank loan
  if (getBot().cash < targetAmount && !getBot().loan && cur.loanOptions.length > 0) {
    const needed = targetAmount - getBot().cash;
    const sorted = [...cur.loanOptions].sort((a, b) => a.amount - b.amount);
    const chosen = sorted.find((o) => o.amount >= needed) ?? sorted[sorted.length - 1];
    try {
      cur = applyGameAction(cur, botId, { action: "take_loan", amount: chosen.amount }, undefined, rng);
    } catch {
      // ignore if blocked
    }
  }

  // 2. Sell branches
  for (let guard = 0; guard < 30 && getBot().cash < targetAmount; guard++) {
    const bot = getBot();
    const candidates = cur.board
      .filter((t) => t.owner === bot.color && t.stars > 0)
      .sort((a, b) => b.stars - a.stars || a.branchCost - b.branchCost);
    if (candidates.length === 0) break;
    let sold = false;
    for (const tile of candidates) {
      try {
        cur = applyGameAction(cur, botId, { action: "sell", cell: tile.pos }, undefined, rng);
        sold = true;
        break;
      } catch {
        continue;
      }
    }
    if (!sold) break;
  }

  // 3. Pawn properties
  for (let guard = 0; guard < 40 && getBot().cash < targetAmount; guard++) {
    const bot = getBot();
    const candidates = cur.board
      .filter((t) => t.owner === bot.color && t.pawnRounds === 0 && t.stars === 0)
      .sort((a, b) => a.baseCost - b.baseCost);
    if (candidates.length === 0) break;
    let pawned = false;
    for (const tile of candidates) {
      try {
        cur = applyGameAction(cur, botId, { action: "pawn", cell: tile.pos }, undefined, rng);
        pawned = true;
        break;
      } catch {
        continue;
      }
    }
    if (!pawned) break;
  }

  return cur;
}

function preRollManagement(state: GameState, botId: number, rng: Rng): GameState {
  let cur = state;
  const getBot = () => cur.players.find((p) => p.id === botId)!;

  // Use free branch subsidy
  if ((getBot().cards.subsidy_branch ?? 0) > 0) {
    const bot = getBot();
    for (const tile of cur.board) {
      if (
        tile.owner === bot.color &&
        tile.stars < cur.rules.maxStars &&
        tile.companyType &&
        cur.rules.allowBuildTypes.includes(tile.companyType)
      ) {
        try {
          cur = applyGameAction(cur, botId, { action: "use_subsidy", cell: tile.pos }, undefined, rng);
          break;
        } catch {
          continue;
        }
      }
    }
  }

  // Build branch if comfortable reserve
  if (getBot().buildsUsedThisTurn < cur.rules.buildPerTurn) {
    const bot = getBot();
    const buildable = cur.board
      .filter(
        (t) =>
          t.owner === bot.color &&
          t.stars < cur.rules.maxStars &&
          t.companyType &&
          cur.rules.allowBuildTypes.includes(t.companyType) &&
          (!cur.rules.requireMonopolyToBuild || t.monopoly),
      )
      .sort((a, b) => a.stars - b.stars || a.branchCost - b.branchCost);
    for (const tile of buildable) {
      if (getBot().cash - tile.branchCost >= 2500) {
        try {
          cur = applyGameAction(cur, botId, { action: "build", cell: tile.pos }, undefined, rng);
          break;
        } catch {
          continue;
        }
      }
    }
  }

  // Unpawn if comfortable reserve
  const mortgaged = cur.board
    .filter((t) => t.owner === getBot().color && t.pawnRounds > 0)
    .sort((a, b) => a.baseCost - b.baseCost);
  for (const tile of mortgaged) {
    const bot = getBot();
    if ((bot.cards.cheap_unpawn ?? 0) > 0 && bot.cash - tile.cheapUnpawnPrice >= 2000) {
      try {
        cur = applyGameAction(cur, botId, { action: "use_cheap_unpawn", cell: tile.pos }, undefined, rng);
        break;
      } catch {
        continue;
      }
    } else if (bot.cash - tile.unpawnPrice >= 3500) {
      try {
        cur = applyGameAction(cur, botId, { action: "unpawn", cell: tile.pos }, undefined, rng);
        break;
      } catch {
        continue;
      }
    }
  }

  return cur;
}

function chooseFlightTarget(state: GameState, bot: PlayerState): number {
  const ownedGroups = new Set(
    state.board.filter((t) => t.owner === bot.color && t.group !== null).map((t) => t.group!),
  );
  let bestPos = bot.pos !== state.rules.startPos ? state.rules.startPos : (bot.pos + 1) % state.board.length;
  let bestScore = -1;
  for (const tile of state.board) {
    if (tile.pos === bot.pos || tile.kind !== "company") continue;
    if (tile.owner === null && bot.cash >= tile.purchasePrice + 1000) {
      const score = tile.purchasePrice + (tile.group !== null && ownedGroups.has(tile.group) ? 3000 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestPos = tile.pos;
      }
    }
  }
  return bestPos;
}

export function runBotStep(inputState: GameState, rng: Rng = defaultRng): GameState | null {
  if (!inputState.started || inputState.phase === "finished") return null;
  if (!inputState.players.some((p) => p.isBot)) return null;

  if (!inputState.players.some((p) => !p.isBot && !p.lost)) {
    const copy = structuredClone(inputState);
    if (finishIfNoHumans(copy)) {
      copy.version += 1;
      copy.revision += 1;
      return copy;
    }
    return null;
  }

  if (inputState.pending?.kind === "law_implementing") return null;

  // 1. Vote on pending AI law
  if (inputState.pending?.kind === "law_vote") {
    const votes = inputState.pending.votes;
    const voter = inputState.players.find((p) => !p.lost && p.isBot && !(String(p.color) in votes));
    if (!voter) return null;
    return applyGameAction(inputState, voter.id, { action: "vote_law", vote: rng.random() < 0.78 ? "yes" : "no" }, undefined, rng);
  }

  // 2. Auction bid / pass
  if (inputState.phase === "auction" && inputState.pending?.kind === "auction") {
    const auc = inputState.pending;
    const bidder = inputState.players.find((p) => p.color === auc.bidder);
    if (!bidder || !bidder.isBot || bidder.lost) return null;
    const tile = inputState.board[auc.cell];
    const ownsGroup =
      tile.group !== null &&
      (inputState.groups[tile.group]?.some((pos) => inputState.board[pos]?.owner === bidder.color) ?? false);
    const maxWilling = Math.floor(tile.purchasePrice * (ownsGroup ? 1.35 : 1.0));
    const shouldBid = bidder.cash >= auc.price + 1500 && auc.price <= maxWilling;
    return applyGameAction(inputState, bidder.id, { action: shouldBid ? "bid" : "pass_bid" }, undefined, rng);
  }

  // 3. Incoming trade offer
  if (inputState.trade) {
    const recipient = inputState.players.find((p) => p.color === inputState.trade!.to);
    if (!recipient || !recipient.isBot || recipient.lost) return null;
    const inVal = evalTradeTerms(inputState, inputState.trade.give);
    const outVal = evalTradeTerms(inputState, inputState.trade.take);
    const decision = inVal >= outVal * 0.92 ? "accept_trade" : "reject_trade";
    try {
      return applyGameAction(inputState, recipient.id, { action: decision }, undefined, rng);
    } catch (err) {
      if (err instanceof GameError) {
        return applyGameAction(inputState, recipient.id, { action: "reject_trade" }, undefined, rng);
      }
      throw err;
    }
  }

  // 4. Custom law prompt (Server-Driven UI)
  if (inputState.pending?.kind === "law_prompt") {
    const ui = inputState.pending.ui;
    const actorColor = ui.actorColor ?? inputState.turn;
    const actor = inputState.players.find((p) => p.color === actorColor);
    if (!actor || !actor.isBot || actor.lost) return null;

    // First try law's own botDecide hook
    const law = inputState.laws.find((l) => l.id === ui.lawId);
    if (law) {
      const dummyCallbacks: EngineCallbacks = {
        note() {}, fx() {}, charge() {}, pay() {}, movePlayer() {},
        landOnCurrentTile() {}, sendToPrison() {}, finishLanding() {},
        nextTurn() {}, resetDeadline() {},
      };
      const simulation = structuredClone(inputState);
      const discardSimulation = eventCheckpoint();
      const decisionRes = runSingleLawHook<unknown>(
        simulation,
        simulation.laws.find((l) => l.id === law.id)!,
        "botDecide",
        (ctx) => [simulation.pending?.kind === "law_prompt" ? simulation.pending.ui : null, ctx],
        simulation.players.find((p) => p.id === actor.id)!,
        dummyCallbacks,
        rng,
      );
      discardSimulation();
      if (decisionRes.ran && !decisionRes.crashed && decisionRes.result && typeof decisionRes.result === "object") {
        const dec = decisionRes.result as { name?: string; payload?: Record<string, unknown> };
        if (typeof dec.name === "string" && dec.name.length > 0) {
          try {
            return applyGameAction(
              inputState,
              actor.id,
              { action: "law_action", lawId: law.id, name: dec.name, payload: dec.payload ?? {} },
              undefined,
              rng,
            );
          } catch {
            // Fall through to automatic UI button/picker fallback
          }
        }
      }
    }

    // Automatic smart selection from Server-Driven UI!
    const enabledButtons = (ui.buttons ?? []).filter((b) => !b.disabled);
    if (enabledButtons.length > 0) {
      const chosen = rng.pick(enabledButtons);
      try {
        return applyGameAction(
          inputState,
          actor.id,
          { action: "law_action", lawId: ui.lawId, name: chosen.action, payload: chosen.payload ?? {} },
          undefined,
          rng,
        );
      } catch {
        // try remaining buttons
        for (const btn of enabledButtons) {
          try {
            return applyGameAction(
              inputState,
              actor.id,
              { action: "law_action", lawId: ui.lawId, name: btn.action, payload: btn.payload ?? {} },
              undefined,
              rng,
            );
          } catch {
            continue;
          }
        }
      }
    }
    if (ui.pickTile) {
      const allowed = ui.pickTile.allowedPos?.length
        ? ui.pickTile.allowedPos
        : inputState.board.map((t: BoardTile) => t.pos);
      const pos = rng.pick(allowed);
      try {
        return applyGameAction(
          inputState,
          actor.id,
          { action: "law_action", lawId: ui.lawId, name: ui.pickTile.action, payload: { pos, cell: pos } },
          undefined,
          rng,
        );
      } catch {
        // fallback below
      }
    }
    if (ui.pickPlayer) {
      const allowed = ui.pickPlayer.allowedColors?.length
        ? ui.pickPlayer.allowedColors
        : inputState.players.filter((p) => !p.lost && p.color !== actor.color).map((p) => p.color);
      if (allowed.length > 0) {
        const target = rng.pick(allowed);
        try {
          return applyGameAction(
            inputState,
            actor.id,
            { action: "law_action", lawId: ui.lawId, name: ui.pickPlayer.action, payload: { target, color: target } },
            undefined,
            rng,
          );
        } catch {
          // fallback below
        }
      }
    }
    // Safe escape so bot never hangs if law didn't wire a valid bot path
    const escaped = structuredClone(inputState);
    escaped.pending = null;
    escaped.phase = "roll";
    escaped.version += 1;
    escaped.revision += 1;
    return escaped;
  }

  // 5. Active turn belongs to a bot
  const actor = inputState.players.find((p) => p.color === inputState.turn);
  if (!actor || actor.lost || !actor.isBot) return null;

  if (inputState.phase === "order") {
    return applyGameAction(inputState, actor.id, { action: "roll" }, undefined, rng);
  }

  if (inputState.phase === "roll") {
    for (const law of inputState.laws) {
      const action = botGameAction(inputState, law, actor);
      if (action) return applyGameAction(inputState,actor.id,action,undefined,rng);
    }
    let cur = preRollManagement(inputState, actor.id, rng);
    const bot = cur.players.find((p) => p.id === actor.id)!;
    if (bot.inPrison) {
      if (bot.jailCards > 0) {
        cur = applyGameAction(cur, actor.id, { action: "use_jail_card" }, undefined, rng);
      } else if (bot.cash >= Math.max(4000, cur.rules.bailCost + 1000)) {
        cur = applyGameAction(cur, actor.id, { action: "bail" }, undefined, rng);
      }
    }
    if (cur.phase === "roll") {
      cur = applyGameAction(cur, actor.id, { action: "roll" }, undefined, rng);
    }
    return cur;
  }

  if (inputState.phase === "resolve" && inputState.pending) {
    const p = inputState.pending;
    if (p.kind === "purchase") {
      const tile = inputState.board[p.cell];
      const ownsGroup =
        tile.group !== null &&
        (inputState.groups[tile.group]?.some((pos) => inputState.board[pos]?.owner === actor.color) ?? false);
      if (actor.cash >= p.amount && (actor.cash - p.amount >= 1000 || ownsGroup)) {
        return applyGameAction(inputState, actor.id, { action: "buy_company" }, undefined, rng);
      }
      return applyGameAction(inputState, actor.id, { action: "start_auction" }, undefined, rng);
    }
    if (p.kind === "casino") {
      const bet = inputState.rules.casinoBet;
      if (actor.cash >= Math.max(4500, bet + 1500)) {
        const sides = Array.from({ length: inputState.rules.casinoSides }, (_, i) => i + 1);
        const picks = rng.shuffle(sides).slice(0, Math.min(2, inputState.rules.casinoMaxPicks));
        return applyGameAction(inputState, actor.id, { action: "casino", picks }, undefined, rng);
      }
      return applyGameAction(inputState, actor.id, { action: "casino", picks: [] }, undefined, rng);
    }
    if (p.kind === "risk_choice") {
      const choice = actor.cash >= p.safeCost + 2000 ? "safe" : "risk";
      return applyGameAction(inputState, actor.id, { action: "risk_choice", choice }, undefined, rng);
    }
    if (p.kind === "flight_choice") {
      return applyGameAction(inputState, actor.id, { action: "choose_flight", cell: chooseFlightTarget(inputState, actor) }, undefined, rng);
    }
    if (p.kind === "swap_choice") {
      const target = rng.pick(p.targets);
      return applyGameAction(inputState, actor.id, { action: "choose_swap", target }, undefined, rng);
    }
    if (p.kind === "rent" || p.kind === "chance" || p.kind === "tax" || p.kind === "taxi" || p.kind === "prison_fine" || p.kind === "loan_repay") {
      if (p.kind === "rent" && p.amount >= 600 && (actor.cards.rent_immunity ?? 0) > 0) {
        return applyGameAction(inputState, actor.id, { action: "use_rent_immunity" }, undefined, rng);
      }
      let cur = inputState;
      if (p.amount > 0 && actor.cash < p.amount) {
        cur = raiseCashForBot(cur, actor.id, p.amount, rng);
      }
      const updatedActor = cur.players.find((pl) => pl.id === actor.id)!;
      if (updatedActor.cash >= p.amount || cur.rules.allowNegativeCash) {
        return applyGameAction(cur, actor.id, { action: "settle" }, undefined, rng);
      }
      return applyGameAction(cur, actor.id, { action: "bankrupt" }, undefined, rng);
    }
  }

  return null;
}
