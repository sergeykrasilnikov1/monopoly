import type { GameRules, LawEffect, PlayerState } from "@govnopoly/shared";
import { requireCond } from "../errors.js";
import type { LawContext, PriceKind } from "./hooks.js";

interface Effect {
  modifyRules?(rules: GameRules): Partial<GameRules>;
  modifyPrice?(kind: PriceKind, amount: number): number;
  onActivate?(ctx: LawContext): void;
  afterRoll?(dice: number[], double: boolean, player: PlayerState, ctx: LawContext): void;
  onAction?(name: string, payload: unknown, ctx: LawContext): boolean;
}

export const effects: Record<LawEffect, Effect> = {
  goldenDice: {
    modifyRules: () => ({ diceCount: 3, boardTheme: "gold" }),
    afterRoll(dice, _, player, ctx) {
      if (new Set(dice).size === dice.length) return;
      const poorest = ctx.living.filter(p => p !== player).sort((a, b) => a.cash + a.assets - b.cash - b.assets)[0];
      ctx.pay(player, 500);
      if (poorest) ctx.pay(poorest, 500);
      ctx.fx("confetti", { reason: "golden_dice" });
      ctx.note("⚖️ Золотые кубики: +500 ₽ бросающему и +500 ₽ отстающему!");
    },
  },
  wheel: {
    onActivate({ storage }) {
      storage.spunRound = {};
      storage.lastResult = null;
    },
    onAction(name, _, ctx) {
      if (name !== "spin_wheel" || !ctx.me) return false;
      const me = ctx.me;
      const spins = ctx.storage.spunRound as Record<string, number>;
      requireCond(spins[me.color] !== ctx.state.round, "Вы уже крутили Колесо Фортуны в этом круге!");
      spins[me.color] = ctx.state.round;
      const delta = Math.max(-Math.max(0, me.cash), ctx.pick([1500, 800, 300, -500, 1000, -300]));
      if (delta >= 0) ctx.pay(me, delta);
      else ctx.charge(me, -delta);
      ctx.fx(delta >= 0 ? "confetti" : "shake");
      ctx.storage.lastResult = { player: me.displayName, delta, ts: ctx.now };
      ctx.note(`🎡 Колесо Фортуны: ${me.displayName} ${delta >= 0 ? "+" : ""}${ctx.fmt(delta)} ₽!`);
      return true;
    },
  },
  rent: {
    modifyRules: rules => ({ taxAmount: Math.floor(rules.taxAmount / 2), taxiAmount: Math.floor(rules.taxiAmount / 2) }),
    modifyPrice: (kind, amount) => kind === "rent" ? Math.round(amount * 1.5) : amount,
    onActivate: ctx => ctx.fx("toast", { title: "📈 Взлёт аренды", text: "Аренда ×1.5, налоги ×0.5!" }),
  },
  reverse: {
    modifyRules: () => ({ moveDirection: -1, startBonus: 3000, boardTheme: "neon" }),
    onActivate: ctx => ctx.fx("shake"),
  },
  discount: {
    modifyRules: () => ({ requireMonopolyToBuild: false, buildPerTurn: 2 }),
    modifyPrice: (kind, amount) => kind === "purchase" ? Math.floor(amount * 0.75) : amount,
    onActivate: ctx => ctx.fx("confetti"),
  },
};
