import {
  parseLawSpec,
  type BoardTile,
  type GameRules,
  type LawMemory,
  type LawOp,
  type LawSpec,
  type PlayerState,
  type Trigger,
  type InventoryCardKey,
  type Op,
} from "@govnopoly/shared";
import { releaseTile } from "../core.js";
import { playGame, settleGame, startGame } from "./games.js";
import type { LawContext, PriceKind } from "./hooks.js";

const cards: Partial<Record<Op, InventoryCardKey>> = {
  shield: "rent_immunity",
  inspection: "inspection",
  subsidy: "subsidy_branch",
  buyback: "cheap_unpawn",
};

function byWealth(ctx: LawContext) {
  return ctx.living.sort((a, b) => a.cash + a.assets - (b.cash + b.assets) || a.color - b.color);
}

function applyEvent(ctx: LawContext, op: LawOp, actor?: PlayerState) {
  const { type, value, target } = op;
  const living = byWealth(ctx);
  if (!living.length) return;
  const players =
    target === "all"
      ? living
      : target === "poor"
        ? living.slice(0, 1)
        : target === "rich"
          ? living.slice(-1)
          : target === "random"
            ? [ctx.pick(living)]
            : actor
              ? [actor]
              : [];
  for (const p of players) {
    const card = cards[type];
    if (card) {
      ctx.addCard(p, card, value);
      continue;
    }
    switch (type) {
      case "pay":
        ctx.pay(p, value);
        break;
      case "fine":
        ctx.charge(p, value);
        break;
      case "dividend":
        ctx.pay(p, value * ctx.board.filter((t) => t.owner === p.color).length);
        break;
      case "lottery":
        ctx.pay(p, ctx.randInt(0, value));
        break;
      case "veto":
        p.vetoTokens += value;
        break;
      case "jail":
        p.jailCards += value;
        break;
      case "move":
        if (!p.inPrison) ctx.movePlayer(p, value * ctx.rules.moveDirection);
        break;
      case "teleport":
        if (!p.inPrison) ctx.teleport(p, value);
        break;
      case "steal":
      case "alliance": {
        const others = living.filter((o) => o.color !== p.color);
        if (!others.length) break;
        const other = ctx.pick(others);
        if (type === "steal") ctx.transfer(other, p, value);
        else {
          ctx.pay(p, value);
          ctx.pay(other, value);
        }
        break;
      }
      case "nationalize": {
        const free = ctx.board.filter(
          (t) =>
            t.owner === p.color && !t.stars && !t.pawnRounds && !ctx.board.some((b) => b.group === t.group && b.stars > 0),
        );
        for (const tile of ctx.shuffle(free).slice(0, value)) {
          releaseTile(tile);
          ctx.note("Банку возвращена компания «" + tile.title + "».");
        }
        break;
      }
    }
  }
}

function placeMarks(ctx: LawContext, ops: LawOp[]) {
  const m: LawMemory = ctx.storage;
  const marks: NonNullable<LawMemory["marks"]> = {};
  if (!ops.some((o) => ["portal", "adjacentPortal", "treasure", "trap", "freeze"].includes(o.type))) return;
  const companies = ctx.board.filter((t) => t.kind === "company").map((t) => t.pos);
  const order = ctx.shuffle(companies);
  for (const { type } of ops) {
    if (type === "adjacentPortal") {
      const adjacent = companies.filter((i) => companies.includes(i + 1));
      if (!adjacent.length) throw new Error("Нет соседних компаний для порталов.");
      const pos = ctx.pick(adjacent);
      marks[type] = [pos, pos + 1];
      order.splice(order.indexOf(pos), 1);
      order.splice(order.indexOf(pos + 1), 1);
    }
  }
  for (const { type, value } of ops) {
    if (type === "portal") marks.portal = order.splice(0, 2);
    if (type === "treasure" || type === "trap" || type === "freeze") marks[type] = order.splice(0, value);
  }
  m.marks = marks;
}

export function compileSpec(raw: LawSpec) {
  const { ops, game } = parseLawSpec(raw);
  const values = new Map(ops.map((op) => [op.type, op.value]));
  function fire(ctx: LawContext, event: Trigger, actor?: PlayerState) {
    for (const op of ops) if (op.when === event) applyEvent(ctx, op, actor);
  }
  function start(ctx: LawContext) {
    placeMarks(ctx, ops);
    if (game) startGame(ctx, game);
  }
  const hooks = {
    modifyRules(rules: GameRules) {
      for (const { type, value } of ops) {
        switch (type) {
          case "diceCount":
          case "diceSides":
          case "startBonus":
          case "maxDoubles":
          case "prisonMaxTries":
          case "auctionStep":
          case "buildPerTurn":
          case "maxStars":
          case "pawnRounds":
          case "loanInterestPercent":
          case "loanRounds":
          case "maxTradesPerTurn":
          case "casinoSides":
          case "casinoMaxPicks":
            rules[type] = value;
            break;
          case "reverse":
            rules.moveDirection = -1;
            break;
          case "freeBuild":
            rules.requireMonopolyToBuild = false;
            break;
          case "unevenBuild":
            rules.evenBuilding = false;
            break;
          case "tradeBuilt":
            rules.allowTradeBuiltGroups = true;
            break;
        }
      }
      rules.casinoMaxPicks = Math.min(rules.casinoMaxPicks, rules.casinoSides);
      return rules;
    },
    modifyPrice(kind: PriceKind, amount: number, target: { tile?: BoardTile }, ctx: LawContext) {
      const memory: LawMemory = ctx.storage;
      if (kind === "rent" && target.tile && memory.marks?.freeze?.includes(target.tile.pos)) return 0;
      const rate = values.get(kind as Op) ?? 100;
      const market = kind === "purchase" && values.has("marketCrash") ? (memory.purchaseRate ?? 100) : 100;
      return Math.round((amount * rate * market) / 10000);
    },
    onActivate(ctx: LawContext) {
      start(ctx);
      fire(ctx, "activate", ctx.me ?? undefined);
    },
    onRoundEnd(ctx: LawContext) {
      if (game) settleGame(ctx, game);
      fire(ctx, "round");
      const rate = values.get("robin");
      const living = byWealth(ctx);
      if (rate && living.length >= 2) {
        const from = living.at(-1)!,
          to = living[0];
        const paid = ctx.transfer(from, to, Math.floor((from.cash * rate) / 100));
        ctx.note(`Робин Гуд · ${from.displayName} → ${to.displayName} · ${paid} ₽`);
        ctx.fx("banner", { from: from.color, to: to.color, amount: paid });
      }
      if (ctx.law.rounds > 1) start(ctx);
    },
    onExpire(ctx: LawContext) {
      fire(ctx, "expire");
    },
    onPassStart(player: PlayerState, ctx: LawContext) {
      fire(ctx, "start", player);
    },
    onTurnStart(player: PlayerState, ctx: LawContext) {
      fire(ctx, "turn", player);
    },
    afterRoll(dice: number[], double: boolean, player: PlayerState, ctx: LawContext) {
      if (double) fire(ctx, "double", player);
      const gold = values.get("gold");
      if (gold && new Set(dice).size < dice.length) {
        const poor = byWealth(ctx).find((p) => p.color !== player.color);
        ctx.pay(player, gold);
        if (poor) ctx.pay(poor, gold);
        ctx.fx("confetti");
      }
      const spread = values.get("marketCrash");
      if (spread) {
        const m: LawMemory = ctx.storage;
        m.purchaseRate = 100 + ctx.randInt(-spread, spread);
      }
    },
    onLand(tile: BoardTile, player: PlayerState, _dice: number, ctx: LawContext) {
      const marks = (ctx.storage as LawMemory).marks ?? {};
      const portal = marks.portal ?? marks.adjacentPortal;
      if (portal?.includes(tile.pos)) {
        ctx.teleport(player, portal[0] === tile.pos ? portal[1] : portal[0]);
        ctx.note("Портал → " + ctx.board[player.pos].title);
        ctx.fx("flash_tile", { pos: player.pos, color: "#b59aff" });
      }
      for (const type of ["treasure", "trap"] as const) {
        const list = marks[type];
        if (!list?.includes(player.pos)) continue;
        list.splice(list.indexOf(player.pos), 1);
        if (type === "treasure") {
          ctx.pay(player, 1000);
          ctx.fx("confetti");
        } else {
          ctx.charge(player, 500);
          ctx.fx("shake");
        }
        ctx.note(player.displayName + (type === "treasure" ? " открывает сундук." : " попадает в ловушку."));
      }
      fire(ctx, "land", player);
    },
    onAction(name: string, payload: Record<string, unknown>, ctx: LawContext) {
      return game ? playGame(ctx, game, name, payload) : false;
    },
  };
  // Avoid a state checkpoint and hundreds of price contexts for inactive hooks.
  const uses = (when: Trigger) => ops.some((op) => op.when === when);
  const has = (...types: Op[]) => types.some((t) => values.has(t));
  const marks = has("portal", "adjacentPortal", "treasure", "trap", "freeze");
  const prices = has(
    "rent",
    "purchase",
    "tax",
    "taxi",
    "bail",
    "casino_bet",
    "casino_payout",
    "pawn",
    "unpawn",
    "cheap_unpawn",
    "loan_debt",
    "branch",
    "branch_sell",
    "auction_start",
    "freeze",
    "marketCrash",
  );
  return {
    modifyRules: ops.length ? hooks.modifyRules : undefined,
    modifyPrice: prices ? hooks.modifyPrice : undefined,
    onActivate: game || marks || uses("activate") ? hooks.onActivate : undefined,
    onRoundEnd: game || marks || uses("round") || has("robin") ? hooks.onRoundEnd : undefined,
    onExpire: uses("expire") ? hooks.onExpire : undefined,
    onPassStart: uses("start") ? hooks.onPassStart : undefined,
    onTurnStart: uses("turn") ? hooks.onTurnStart : undefined,
    afterRoll: uses("double") || has("gold", "marketCrash") ? hooks.afterRoll : undefined,
    onLand: marks || uses("land") ? hooks.onLand : undefined,
    onAction: game ? hooks.onAction : undefined,
  };
}
