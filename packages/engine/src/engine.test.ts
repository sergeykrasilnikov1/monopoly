import { NEWS_CARDS } from "@govnopoly/shared";
import { describe, expect, it } from "vitest";
import {
  activateImplementedLaw,
  applyGameAction,
  createRoomState,
  enforceTimeout,
  joinRoom,
  runBotStep,
  replaceImplementedLaw,
  startLawVote,
  verifyLawPatch,
  type Rng,
} from "./index.js";

function seqRng(ints: number[], floats: number[] = [0.2]): Rng {
  let i = 0;
  let f = 0;
  return {
    randInt(min, max) {
      const val = ints[i++ % ints.length];
      return Math.max(min, Math.min(max, val));
    },
    random() {
      return floats[f++ % floats.length];
    },
    pick(items) {
      return items[0];
    },
    shuffle(items) {
      return [...items];
    },
  };
}

function setupStartedGame(withBot = false) {
  let state = createRoomState({
    roomId: 1,
    roomName: "Test",
    creatorId: 1,
    capacity: 2,
    turnTimeout: 60,
    aiLawsEnabled: true,
  });
  state = joinRoom(state, { id: 1, username: "Иван" });
  state = joinRoom(state, { id: 2, username: withBot ? "Бот Валера" : "Ольга", isBot: withBot });
  // Order roll-off: player 1 rolls 6, player 2 rolls 2 -> player 1 goes first
  state = applyGameAction(state, 1, { action: "roll" }, state.revision, seqRng([6]));
  state = applyGameAction(state, 2, { action: "roll" }, state.revision, seqRng([2]));
  return state;
}

describe("Govnopoly v2 Modding-First Engine", () => {
  it("records chat without running price hooks or advancing the gameplay revision", () => {
    const state = activateImplementedLaw(setupStartedGame(), {
      id: "count-price-hooks",
      title: "Подсчёт цен",
      summary: "",
      drawback: "",
      rounds: 2,
      estimatedSeconds: 0,
      prompt: "",
      proposerColor: 0,
      code: `return {
        modifyPrice(_kind, amount, _target, ctx) {
          ctx.storage.calls = (ctx.storage.calls ?? 0) + 1;
          return amount;
        }
      };`,
      uiCode: "",
      uiCompiled: "",
      css: "",
      storage: {},
      createdAt: Date.now(),
    });
    expect(state.laws[0].storage.calls).toBeGreaterThan(0);
    const next = applyGameAction(state, 1, { action: "chat", message: "  Привет  " });
    expect(next.log.at(-1)?.text).toBe("Иван: Привет");
    expect(next.version).toBe(state.version + 1);
    expect(next.revision).toBe(state.revision);
    expect(next.laws[0].storage.calls).toBe(state.laws[0].storage.calls);
    expect(next.fx).toEqual([]);
  });

  it("completes order roll, movement, purchase, rent, and building", () => {
    let state = setupStartedGame();
    expect(state.phase).toBe("roll");
    expect(state.turn).toBe(0);

    // Roll [1, 2] -> lands on pos 3 (company), buys it
    state = applyGameAction(state, 1, { action: "roll" }, state.revision, seqRng([1, 2]));
    expect(state.pending?.kind).toBe("purchase");
    state = applyGameAction(state, 1, { action: "buy_company" }, state.revision);
    expect(state.board[3].owner).toBe(0);
    expect(state.turn).toBe(1);

    // Player 2 rolls [1, 2] -> lands on pos 3 -> pays rent to player 1
    const cashBefore = state.players[0].cash;
    state = applyGameAction(state, 2, { action: "roll" }, state.revision, seqRng([1, 2]));
    expect(state.pending?.kind).toBe("rent");
    const rentAmt = state.pending?.kind === "rent" ? state.pending.amount : 0;
    expect(rentAmt).toBeGreaterThan(0);
    state = applyGameAction(state, 2, { action: "settle" }, state.revision);
    expect(state.players[0].cash).toBe(cashBefore + rentAmt);
  });

  it("modifies rules declaratively (3xd10, reverse direction, build without monopoly, free companies)", () => {
    let state = setupStartedGame();
    const law = {
      id: "law-rules",
      title: "Хаос-рынок",
      summary: "3 кубика d10, обратное движение, бесплатные компании, постройка без монополии.",
      drawback: "",
      rounds: 2,
      estimatedSeconds: 15,
      prompt: "хаос",
      proposerColor: 0,
      code: `
        return {
          modifyRules(rules) {
            return {
              ...rules,
              diceCount: 3,
              diceSides: 10,
              moveDirection: -1,
              requireMonopolyToBuild: false,
              buildPerTurn: 3,
              boardTheme: "neon",
            };
          },
          modifyPrice(kind, amount) {
            if (kind === "purchase") return 0;
            return amount;
          }
        };
      `,
      uiCode: "",
      css: "",
    };

    const verified = verifyLawPatch(law, state);
    expect(verified.ok).toBe(true);

    state = activateImplementedLaw(state, { ...law, uiCompiled: verified.uiCompiled, storage: {}, createdAt: Date.now() });
    expect(state.rules.diceCount).toBe(3);
    expect(state.rules.diceSides).toBe(10);
    expect(state.rules.moveDirection).toBe(-1);
    expect(state.rules.boardTheme).toBe("neon");
    expect(state.board[1].purchasePrice).toBe(0);

    // Roll 3 dice [1, 2, 3] = 6 steps BACKWARD from 0 -> pos 34 (DNS)
    state = applyGameAction(state, 1, { action: "roll" }, state.revision, seqRng([1, 2, 3]));
    expect(state.dice).toEqual([1, 2, 3]);
    expect(state.players[0].pos).toBe(34);
    expect(state.pending?.kind).toBe("purchase");
    if (state.pending?.kind === "purchase") {
      expect(state.pending.amount).toBe(0);
    }
    state = applyGameAction(state, 1, { action: "buy_company" }, state.revision);
    expect(state.board[34].owner).toBe(0);
  });

  it("supports Server-Driven UI (ctx.prompt) and bots automatically interact with it", () => {
    let state = setupStartedGame(true);
    const law = {
      id: "law-duel",
      title: "Выбор бонуса",
      summary: "Перед броском выбери +1000 ₽ или телепорт на Старт.",
      drawback: "",
      rounds: 3,
      estimatedSeconds: 20,
      prompt: "выбор бонуса",
      proposerColor: 0,
      code: `
        return {
          beforeRoll(player, ctx) {
            if (ctx.storage.usedTurn === ctx.state.round + ":" + player.color) return;
            ctx.storage.usedTurn = ctx.state.round + ":" + player.color;
            ctx.prompt({
              title: "Бонус круга!",
              description: "Выберите награду перед броском.",
              accent: "gold",
              actorColor: player.color,
              buttons: [
                { label: "+1 000 ₽", action: "take_cash", variant: "gold" },
                { label: "Пропустить", action: "skip", variant: "secondary" },
              ],
            });
            return "handled";
          },
          onAction(name, payload, ctx) {
            if (name === "take_cash") {
              ctx.pay(ctx.me, 1000);
              ctx.clearPending();
              ctx.state.phase = "roll";
              return true;
            }
            if (name === "skip") {
              ctx.clearPending();
              ctx.state.phase = "roll";
              return true;
            }
            return false;
          }
        };
      `,
      uiCode: `
        return {
          slot: "banner",
          Component: ({ state }) => (
            <div className="text-xs text-amber-200 font-bold">Активен бонус круга #{state.round}</div>
          )
        };
      `,
      css: "",
    };

    const verified = verifyLawPatch(law, state);
    expect(verified.ok).toBe(true);
    expect(verified.uiCompiled.length).toBeGreaterThan(20);

    state = activateImplementedLaw(state, { ...law, uiCompiled: verified.uiCompiled, storage: {}, createdAt: Date.now() });

    // Player 1 triggers prompt via roll
    const cashBefore = state.players[0].cash;
    state = applyGameAction(state, 1, { action: "roll" }, state.revision, seqRng([2, 3]));
    expect(state.pending?.kind).toBe("law_prompt");
    state = applyGameAction(state, 1, { action: "law_action", lawId: "law-duel", name: "take_cash" }, state.revision);
    expect(state.players[0].cash).toBe(cashBefore + 1000);
    expect(state.phase).toBe("roll");

    // Player 1 rolls normally -> moves -> ends turn -> Bot turn!
    state = applyGameAction(state, 1, { action: "roll" }, state.revision, seqRng([1, 2]));
    state = applyGameAction(state, 1, { action: "buy_company" }, state.revision);
    expect(state.turn).toBe(1);

    // Bot triggers prompt, then automatically resolves it without hanging!
    state = runBotStep(state, seqRng([1, 2]))!;
    expect(state.pending?.kind).toBe("law_prompt");
    state = runBotStep(state, seqRng([1, 2]))!;
    expect(state.pending).toBeNull();
    expect(state.phase).toBe("roll");
  });

  it("rolls back broken law mutations atomically and rejects bad JSX at verify time", () => {
    let state = setupStartedGame();

    // Bad TSX syntax caught immediately by esbuild before activation
    const badUi = verifyLawPatch(
      {
        id: "bad-ui",
        title: "Битый JSX",
        summary: "Битый",
        drawback: "",
        rounds: 2,
        estimatedSeconds: 10,
        prompt: "битый",
        proposerColor: 0,
        code: "",
        uiCode: "return () => <div>unclosed;",
        css: "",
      },
      state,
    );
    expect(badUi.ok).toBe(false);
    expect(badUi.stage).toBe("ui_compile");

    // Runtime crash in onLand rolls back partial cash mutation and auto-cancels law
    const crashyLaw = {
      id: "crashy",
      title: "Краш при попадании",
      summary: "Падает",
      drawback: "",
      rounds: 2,
      estimatedSeconds: 10,
      prompt: "краш",
      proposerColor: 0,
      code: `
        return {
          onLand(tile, player, diceSum, ctx) {
            player.cash = 999999;
            throw new Error("boom!");
          }
        };
      `,
      uiCode: "",
      uiCompiled: "",
      css: "",
      storage: {},
      createdAt: Date.now(),
    };
    state = activateImplementedLaw(state, crashyLaw);
    const beforeCash = state.players[0].cash;
    state = applyGameAction(state, 1, { action: "roll" }, state.revision, seqRng([1, 2]));
    expect(state.players[0].cash).toBe(beforeCash); // partial mutation rolled back!
    expect(state.laws).toEqual([]); // broken law auto-removed
  });

  it("handles law voting, veto, and timeout safely on custom pending", () => {
    let state = setupStartedGame();
    state = startLawVote(state, 1, {
      id: "v1",
      title: "Тест-закон",
      summary: "Описание",
      drawback: "",
      rounds: 3,
      estimatedSeconds: 10,
      prompt: "тест",
    });
    expect(state.pending?.kind).toBe("law_vote");
    state = applyGameAction(state, 2, { action: "vote_law", vote: "veto" }, state.revision);
    expect(state.pending).toBeNull();
    expect(state.players[1].vetoTokens).toBe(0);

    // Timeout on custom law_prompt cleanly finishes landing
    state.phase = "resolve";
    state.pending = {
      kind: "law_prompt",
      ui: { lawId: "missing", title: "Тест" },
    };
    state.turnDeadline = Date.now() / 1000 - 10;
    const afterTimeout = enforceTimeout(state);
    expect(afterTimeout).not.toBeNull();
    expect(afterTimeout!.pending).toBeNull();
    expect(afterTimeout!.phase).toBe("roll");
  });

  it("smoke-tests api.lawAction names from uiCode against backend onAction in verifyLawPatch", () => {
    const state = setupStartedGame();
    const mismatch = verifyLawPatch(
      {
        id: "mismatch-act",
        title: "Битое действие",
        summary: "UI зовёт несуществующее действие",
        drawback: "",
        rounds: 2,
        estimatedSeconds: 10,
        prompt: "тест",
        proposerColor: 0,
        code: `
          return {
            onAction(name, payload, ctx) {
              if (name === "real_action") return true;
              return false;
            }
          };
        `,
        uiCode: `
          return ({ api }) => <button onClick={() => api.lawAction("typo_action", {})}>Click</button>;
        `,
        css: "",
      },
      state,
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.stage).toBe("simulate");
    expect(mismatch.error).toContain("typo_action");

    // Runtime JSX crash inside Component on real props caught before activation
    const badRender = verifyLawPatch(
      {
        id: "bad-render",
        title: "Падает при рендере",
        summary: "Опечатка в JSX",
        drawback: "",
        rounds: 2,
        estimatedSeconds: 10,
        prompt: "тест",
        proposerColor: 0,
        code: "return { onActivate(ctx) { ctx.storage.ok = true; } };",
        uiCode: "return ({ storage }) => <div>{storage.nonExistent.deepProp}</div>;",
        css: "",
      },
      state,
    );
    expect(badRender.ok).toBe(false);
    expect(badRender.stage).toBe("ui_compile");

    // repeal_law cleanly expires and removes an active law
    const goodLaw = {
      id: "repeal-me",
      title: "Временный закон",
      summary: "Тест отмены",
      drawback: "",
      rounds: 3,
      estimatedSeconds: 10,
      prompt: "тест",
      proposerColor: 0,
      code: "return { onActivate(ctx) { ctx.board[1].badge = 'TEST'; }, onExpire(ctx) { ctx.board[1].badge = null; } };",
      uiCode: "",
      uiCompiled: "",
      css: "",
      storage: {},
      createdAt: Date.now(),
    };
    let s2 = activateImplementedLaw(state, goodLaw);
    expect(s2.board[1].badge).toBe("TEST");
    s2 = applyGameAction(s2, 1, { action: "repeal_law", lawId: "repeal-me" });
    expect(s2.laws).toHaveLength(0);
    expect(s2.board[1].badge).toBeNull();
  });
});

function testLaw(code: string) {
  return {
    id: "test-law", title: "Проверка", summary: "", drawback: "", rounds: 3,
    estimatedSeconds: 0, prompt: "", proposerColor: 0, code,
    uiCode: "", uiCompiled: "", css: "", storage: {}, createdAt: 1,
  };
}

describe("Law lifecycle and movement", () => {
  it("applies a discount and a rent surcharge once, including player-specific pricing", () => {
    let state = activateImplementedLaw(setupStartedGame(), testLaw(`return {
      modifyPrice(kind, amount, target) {
        if (kind === "purchase") return amount * .75;
        if (kind === "rent") return amount * 1.5 + (target.player?.color === 1 ? 5 : 0);
        return amount;
      }
    }`));
    const price = state.board[3].baseCost * 0.75;
    expect(state.board[3].purchasePrice).toBe(price);
    state = applyGameAction(state, 1, { action: "roll" }, undefined, seqRng([1, 2]));
    expect(state.pending).toMatchObject({ kind: "purchase", amount: price });
    state = applyGameAction(state, 1, { action: "buy_company" });
    const rent = state.board[3].rent;
    expect(rent).toBe(Math.floor(state.board[3].baseCost / 10) * 1.5);
    state = applyGameAction(state, 2, { action: "roll" }, undefined, seqRng([1, 2]));
    expect(state.pending).toMatchObject({ kind: "rent", amount: rent + 5 });
  });

  it.each(["flight_choice", "swap_choice"] as const)("resolves %s under an active law", (kind) => {
    const state = activateImplementedLaw(setupStartedGame(), testLaw("return { onLand() {} }"));
    state.phase = "resolve";
    state.pending = { kind, targets: [1], eventTitle: "Перемещение" };
    state.players[1].pos = 3;
    const result = applyGameAction(state, 1, kind === "flight_choice"
      ? { action: "choose_flight", cell: 3 }
      : { action: "choose_swap", target: 1 });
    expect(result.pending).toMatchObject({ kind: "purchase", cell: 3 });
  });

  it("follows the active direction to the next oil company", () => {
    const state = activateImplementedLaw(setupStartedGame(), testLaw("return { modifyRules() { return { moveDirection: -1 } } }"));
    state.players[0].pos = 10;
    state.decks.news = [NEWS_CARDS.findIndex((c) => c.effect === "move_oil")];
    const result = applyGameAction(state, 1, { action: "roll" }, undefined, seqRng([1, 2]));
    expect(result.rollPath).toEqual([10, 9, 8, 7, 6, 5]);
  });

  it("continues the same roll on restored objects when a hook crashes", () => {
    const state = activateImplementedLaw(setupStartedGame(), testLaw(`return {
      beforeRoll(p, ctx) {
        p.cash = 0;
        ctx.board[3].owner = 1;
        throw new Error("boom");
      }
    }`));
    const next = applyGameAction(state, 1, { action: "roll" }, undefined, seqRng([1, 2]));
    expect(next.laws).toHaveLength(0);
    expect(next.players[0]).toMatchObject({ pos: 3, cash: state.players[0].cash });
    expect(next.pending).toMatchObject({ kind: "purchase", cell: 3 });
  });

  it("only accepts a law prompt from its intended player", () => {
    const state = activateImplementedLaw(setupStartedGame(), testLaw(`return {
      onActivate(ctx) { ctx.prompt({title:"Выбор", actorColor:1}); },
      onAction(name, payload, ctx) { ctx.clearPending(); return true; }
    }`));
    const action = { action: "law_action", name: "choose" } as const;
    expect(() => applyGameAction(state, 1, action)).toThrow("другого игрока");
    expect(applyGameAction(state, 2, action).pending).toBeNull();
  });

  it("cannot revive a repealed law or remove an unrelated law on expiration failure", () => {
    const law = testLaw('return { onExpire() { throw new Error("boom"); } }');
    let state = activateImplementedLaw(setupStartedGame(), law);
    state = activateImplementedLaw(state, { ...testLaw("return { onLand() {} }"), id: "other" });
    state = applyGameAction(state, 1, { action: "repeal_law", lawId: law.id });
    expect(state.laws.map((l) => l.id)).toEqual(["other"]);
    expect(() => replaceImplementedLaw(state, law.id, law)).toThrow("уже не действует");
  });

  it("isolates closures across games and rejects invalid state before persistence", () => {
    const code = "let n = 0; return { onActivate(ctx) { ctx.storage.counter = ++n; } }";
    for (let i = 0; i < 2; i++) {
      const state = activateImplementedLaw(setupStartedGame(), testLaw(code));
      expect(state.laws[0].storage.counter).toBe(1);
    }
    expect(verifyLawPatch(testLaw("return { onActivate(ctx) { ctx.storage.value = NaN; } }")).ok).toBe(false);
  });

  it("bounds initialization and rendering of generated UI", () => {
    for (const uiCode of ["return {}", "return () => { while (true) {} }"]) {
      expect(verifyLawPatch({ ...testLaw(""), uiCode })).toMatchObject({ ok: false, stage: "ui_compile" });
    }
  });
});

it("rolls back an entire failed price pass and retains other laws", () => {
  const good = testLaw('return { modifyPrice(kind, n) { return kind === "purchase" ? n + 10 : n; } }');
  const broken = testLaw(`return {
    modifyPrice(kind, n, target, ctx) {
      if (kind === "purchase" && target.tile.pos === 3) {
        ctx.players[0].cash = 0;
        throw new Error("bad price");
      }
      return n * 2;
    }
  }`);
  const state = setupStartedGame();
  state.laws.push(good, { ...broken, id: "broken" });
  const result = applyGameAction(state, 1, { action: "roll" }, undefined, seqRng([1, 2]));
  expect(result.players[0].cash).toBe(state.players[0].cash);
  expect(result.laws.map((law) => law.id)).toEqual([good.id]);
  for (const pos of [1, 3, 39]) expect(result.board[pos].purchasePrice).toBe(state.board[pos].baseCost + 10);
  expect(result.pending).toMatchObject({ kind: "purchase", amount: state.board[3].baseCost + 10 });
});

describe("Command routing and economic rules", () => {
  it("checks both trade sides again before applying any transfers", () => {
    const start = setupStartedGame();
    const tile = start.board.find(t => t.kind === "company")!;
    tile.owner = 0;
    const offer = applyGameAction(start, 1, {
      action: "deal", target: 1, giveCells: [tile.pos], giveCash: 0,
      takeCells: [], takeCash: 1200,
    });
    const insolvent = structuredClone(offer);
    insolvent.players[1].cash = 0;
    expect(() => applyGameAction(insolvent, 2, { action: "accept_trade" })).toThrow("недостаточно денег");
    expect(insolvent.board[tile.pos].owner).toBe(0);
    expect(insolvent.trade).not.toBeNull();
    const accepted = applyGameAction(offer, 2, { action: "accept_trade" });
    expect(accepted.players.map(p => p.cash)).toEqual([21200, 18800]);
    expect(accepted.board[tile.pos].owner).toBe(1);
    expect(accepted.trade).toBeNull();
    expect(accepted.revision).toBe(start.revision + 2);
  });

  it("allows only the current bidder and charges the winning price once", () => {
    const start = setupStartedGame();
    const tile = start.board.find(t => t.kind === "company")!;
    start.phase = "resolve";
    start.pending = { kind: "purchase", cell: tile.pos, amount: tile.purchasePrice };
    const auction = applyGameAction(start, 1, { action: "start_auction" });
    if (auction.pending?.kind !== "auction") throw new Error("Missing auction");
    expect(() => applyGameAction(auction, 1, { action: "bid" })).toThrow("ставка другого игрока");
    const bid = applyGameAction(auction, 2, { action: "bid" });
    const sold = applyGameAction(bid, 1, { action: "pass_bid" });
    expect(sold.players[1].cash).toBe(20000 - auction.pending.price);
    expect(sold.board[tile.pos].owner).toBe(1);
    expect(sold.pending).toBeNull();
    expect(sold.fx.some(fx => fx.type === "flash_tile")).toBe(true);
  });

  it("routes automatic and early loan repayment through the same debt calculation", () => {
    const start = setupStartedGame();
    const { amount, debt } = start.loanOptions[0];
    expect(() => applyGameAction(start, 2, { action: "take_loan", amount })).toThrow("ход другого игрока");
    const borrowed = applyGameAction(start, 1, { action: "take_loan", amount });
    const early = applyGameAction(borrowed, 1, { action: "repay_loan" });
    borrowed.phase = "resolve";
    borrowed.pending = { kind: "loan_repay", amount: debt };
    const due = applyGameAction(borrowed, 1, { action: "settle" });
    expect(due.players[0].cash).toBe(20000 + amount - debt);
    expect(due.players[0]).toEqual(early.players[0]);
    expect(due.phase).toBe("roll");
    expect(due.pending).toBeNull();
  });
});
