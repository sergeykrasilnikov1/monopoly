import { DECKS, DECK_LABELS, OIL_POSITIONS, fmtMoney, type DeckName, type GameState, type PlayerState } from "@govnopoly/shared";
import { type Rng } from "./errors.js";
import { type EngineCallbacks } from "./laws/hooks.js";
import { addNote, resetDeadline, getLivingPlayers, addModifier, payPlayer } from "./core.js";
import { startAuctionForTile } from "./auction.js";

function drawCard(state: GameState, deckName: DeckName, rng: Rng) {
  const cards = DECKS[deckName];
  let queue = state.decks[deckName];
  if (!queue || queue.length === 0) {
    queue = rng.shuffle(cards.map((_, i) => i));
  }
  const idx = queue.shift()!;
  state.decks[deckName] = queue;
  return cards[idx];
}

export function triggerCard(
  state: GameState,
  player: PlayerState,
  deckName: DeckName,
  diceSum: number | null,
  rng: Rng,
  callbacks: EngineCallbacks,
): void {
  const card = drawCard(state, deckName, rng);
  const label = DECK_LABELS[deckName];
  state.lastEvent = {
    id: state.version + 1,
    deck: deckName,
    deckLabel: label,
    title: card.title,
    text: card.received,
    player: player.displayName,
    color: player.color,
  };

  switch (card.effect) {
    case "cash":
      state.phase = "resolve";
      state.pending = {
        kind: "chance",
        deck: deckName,
        effect: "cash",
        amount: card.amount,
        eventTitle: card.title,
        eventReceived: card.received,
        eventSettled: card.settled,
      };
      resetDeadline(state);
      addNote(state, `${label} · ${player.displayName}: ${card.received}. Сумма: ${fmtMoney(Math.abs(card.amount))} ₽.`, "event");
      return;

    case "progressive_tax": {
      const payment = Math.floor((Math.max(0, player.cash) * card.percent) / 100 / 100) * 100;
      if (payment === 0) {
        addNote(state, `${label} · ${player.displayName}: ${card.received} (0 ₽ — оплата не требуется).`, "event");
        callbacks.finishLanding(state);
      } else {
        state.phase = "resolve";
        state.pending = {
          kind: "chance",
          deck: deckName,
          effect: "cash",
          amount: payment,
          eventTitle: card.title,
          eventReceived: card.received,
          eventSettled: card.settled,
        };
        resetDeadline(state);
        addNote(state, `${label} · ${player.displayName}: ${card.received}. Сумма: ${fmtMoney(payment)} ₽.`, "event");
      }
      return;
    }

    case "small_business": {
      const living = getLivingPlayers(state);
      const poorest = [...living].sort((a, b) => {
        const diff = a.cash + a.assets - (b.cash + b.assets);
        if (diff !== 0) return diff;
        if (a.color === player.color) return -1;
        if (b.color === player.color) return 1;
        return a.color - b.color;
      })[0];
      payPlayer(state, poorest, card.amount);
      addNote(state, `${label} · ${card.title}: ${poorest.displayName} получает ${fmtMoney(card.amount)} ₽.`, "event");
      callbacks.finishLanding(state);
      return;
    }

    case "jail_free":
      player.jailCards += 1;
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.finishLanding(state);
      return;

    case "inventory_card":
      player.cards[card.card] = (player.cards[card.card] ?? 0) + 1;
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.finishLanding(state);
      return;

    case "mortgage_amnesty": {
      const mortgaged = state.board.filter((t) => t.owner === player.color && t.pawnRounds > 0);
      if (mortgaged.length > 0) {
        for (const t of mortgaged) t.pawnRounds += card.bonusRounds;
        addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      } else {
        payPlayer(state, player, card.fallbackCash);
        addNote(state, `${label} · ${player.displayName}: залогов нет — компенсация ${fmtMoney(card.fallbackCash)} ₽.`, "event");
      }
      callbacks.finishLanding(state);
      return;
    }

    case "global_mod":
      addModifier(state, card.mod, card.modTitle, card.rounds);
      addNote(state, `${label} · ${card.title}: ${card.received}.`, "event");
      callbacks.finishLanding(state);
      return;

    case "freeze_rent":
      player.frozen = true;
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.finishLanding(state);
      return;

    case "flight_choice":
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      state.phase = "resolve";
      state.pending = { kind: "flight_choice", eventTitle: card.title };
      resetDeadline(state);
      return;

    case "risk_choice":
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      state.phase = "resolve";
      state.pending = {
        kind: "risk_choice",
        safeCost: card.safeCost,
        riskAmount: card.riskAmount,
        eventTitle: card.title,
      };
      resetDeadline(state);
      return;

    case "privatization": {
      const freeCompanies = state.board.filter((t) => t.kind === "company" && t.owner === null);
      if (freeCompanies.length === 0) {
        payPlayer(state, player, 500);
        addNote(state, `${label} · Приватизация: свободных компаний нет, ${player.displayName} получает 500 ₽.`, "event");
        callbacks.finishLanding(state);
        return;
      }
      const target = rng.pick(freeCompanies);
      addNote(state, `${label} · Приватизация: «${target.title}» выставляется на аукцион!`, "event");
      startAuctionForTile(state, target, target.purchasePrice, rng, callbacks);
      return;
    }

    case "swap_choice": {
      const others = getLivingPlayers(state)
        .filter((p) => p.color !== player.color)
        .map((p) => p.color);
      if (others.length === 0) {
        callbacks.finishLanding(state);
        return;
      }
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      state.phase = "resolve";
      state.pending = { kind: "swap_choice", targets: others, eventTitle: card.title };
      resetDeadline(state);
      return;
    }

    case "relocation":
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.movePlayer(state, player, card.steps * state.rules.moveDirection, rng);
      callbacks.landOnCurrentTile(state, player, diceSum, rng);
      return;

    case "move_start": {
      const n = state.board.length;
      const startPos = state.rules.startPos % n;
      const rawDist =
        state.rules.moveDirection === 1
          ? (startPos - player.pos + n) % n || n
          : -((player.pos - startPos + n) % n || n);
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.movePlayer(state, player, rawDist, rng);
      callbacks.finishLanding(state);
      return;
    }

    case "move_prison":
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.sendToPrison(state, player);
      return;

    case "move_back":
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.movePlayer(state, player, -card.steps * state.rules.moveDirection, rng);
      callbacks.landOnCurrentTile(state, player, diceSum, rng);
      return;

    case "move_oil": {
      const oilTiles = state.board.filter((t) => t.kind === "company" && t.companyType === "oil").map((t) => t.pos);
      const candidates = oilTiles.length ? oilTiles : OIL_POSITIONS;
      const n = state.board.length;
      const dir = state.rules.moveDirection;
      const steps = dir * Math.min(...candidates.map((pos) => ((pos - player.pos) * dir + n) % n || n));
      addNote(state, `${label} · ${player.displayName}: ${card.received}.`, "event");
      callbacks.movePlayer(state, player, steps, rng);
      callbacks.landOnCurrentTile(state, player, diceSum, rng);
      return;
    }

    case "repair": {
      const stars = state.board.filter((t) => t.owner === player.color).reduce((s, t) => s + t.stars, 0);
      const cost = stars * card.perStar;
      if (cost === 0) {
        addNote(state, `${label} · ${player.displayName}: ${card.received} (филиалов нет — оплата не требуется).`, "event");
        callbacks.finishLanding(state);
      } else {
        state.phase = "resolve";
        state.pending = {
          kind: "chance",
          deck: deckName,
          effect: "repair",
          amount: cost,
          eventTitle: card.title,
          eventReceived: card.received,
          eventSettled: card.settled,
        };
        resetDeadline(state);
        addNote(state, `${label} · ${player.displayName}: ${card.received}. Сумма: ${fmtMoney(cost)} ₽.`, "event");
      }
      return;
    }

    case "collect_all":
    case "pay_all": {
      const others = getLivingPlayers(state).filter((p) => p.color !== player.color);
      const total =
        card.effect === "collect_all"
          ? others.reduce((s, o) => s + Math.max(0, Math.min(o.cash, card.perPlayer)), 0)
          : others.length * card.perPlayer;
      const signedAmount = card.effect === "collect_all" ? -total : total;
      state.phase = "resolve";
      state.pending = {
        kind: "chance",
        deck: deckName,
        effect: card.effect,
        amount: signedAmount,
        perPlayer: card.perPlayer,
        eventTitle: card.title,
        eventReceived: card.received,
        eventSettled: card.settled,
      };
      resetDeadline(state);
      addNote(state, `${label} · ${player.displayName}: ${card.received}. Сумма: ${fmtMoney(total)} ₽.`, "event");
      return;
    }
  }
}
