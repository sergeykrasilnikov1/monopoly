import { nowMs, eventCheckpoint, emit } from "../context.js";
import { compileSpec } from "./compiler.js";
import { effects } from "./effects.js";
import {
  DEFAULT_RULES,
  fmtMoney,
  type BoardTile,
  type FXEvent,
  type GameRules,
  type GameState,
  type InventoryCardKey,
  type LawPromptUI,
  type LawRecord,
  type PlayerState,
} from "@govnopoly/shared";
import { GameError, defaultRng, type Rng } from "../errors.js";
import { compileLawHooks, invokeInSandbox, type CompiledLawHooks, type LawHookName } from "./sandbox.js";

export type PriceKind =
  | "purchase"
  | "rent"
  | "branch"
  | "branch_sell"
  | "pawn"
  | "unpawn"
  | "cheap_unpawn"
  | "tax"
  | "taxi"
  | "bail"
  | "start_bonus"
  | "casino_bet"
  | "casino_payout"
  | "loan_debt"
  | "auction_start";

export interface EngineCallbacks {
  note(state: GameState, text: string, kind?: "system" | "chat" | "law" | "event"): void;
  fx(state: GameState, type: FXEvent["type"], payload: Record<string, unknown>): void;
  charge(state: GameState, player: PlayerState, amount: number): void;
  pay(state: GameState, player: PlayerState, amount: number): void;
  movePlayer(state: GameState, player: PlayerState, steps: number, rng: Rng): void;
  landOnCurrentTile(state: GameState, player: PlayerState, diceSum: number | null, rng: Rng): void;
  sendToPrison(state: GameState, player: PlayerState): void;
  finishLanding(state: GameState): void;
  nextTurn(state: GameState, rng: Rng): void;
  resetDeadline(state: GameState): void;
}

export interface LawContext {
  state: GameState;
  rules: GameRules;
  board: BoardTile[];
  players: PlayerState[];
  living: PlayerState[];
  me: PlayerState | null;
  law: LawRecord;
  storage: Record<string, unknown>;
  isBot: boolean;
  note(text: string): void;
  fx(type: FXEvent["type"], payload?: Record<string, unknown>): void;
  charge(player: PlayerState, amount: number): void;
  pay(player: PlayerState, amount: number): void;
  transfer(from: PlayerState, to: PlayerState, amount: number): number;
  movePlayer(player: PlayerState, steps: number): void;
  teleport(player: PlayerState, pos: number, triggerLand?: boolean): void;
  sendToPrison(player: PlayerState): void;
  swapTiles(posA: number, posB: number): void;
  addCard(player: PlayerState, key: InventoryCardKey, delta?: number): void;
  hasModifier(modId: string): boolean;
  addModifier(modId: string, title: string, rounds: number): void;
  prompt(ui: Omit<LawPromptUI, "lawId">): void;
  clearPending(): void;
  finishLanding(): void;
  nextTurn(): void;
  resetDeadline(): void;
  randInt(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
  now: number;
  fmt(value: number): string;
}

export function buildLawContext(
  state: GameState,
  law: LawRecord,
  me: PlayerState | null,
  callbacks: EngineCallbacks,
  rng: Rng = defaultRng,
): LawContext {
  return {
    state,
    rules: state.rules,
    board: state.board,
    players: state.players,
    get living() {
      return state.players.filter((p) => !p.lost);
    },
    me,
    law,
    storage: law.storage,
    isBot: Boolean(me?.isBot),
    note(text: string) {
      callbacks.note(state, String(text), "law");
    },
    fx(type: FXEvent["type"], payload: Record<string, unknown> = {}) {
      callbacks.fx(state, type, payload);
    },
    charge(player: PlayerState, amount: number) {
      const amt = Math.max(0, Math.round(amount));
      const actual = state.rules.allowNegativeCash ? amt : Math.min(Math.max(0, player.cash), amt);
      if (actual > 0) {
        callbacks.charge(state, player, actual);
      }
      return actual;
    },
    pay(player: PlayerState, amount: number) {
      callbacks.pay(state, player, Math.round(amount));
    },
    transfer(from: PlayerState, to: PlayerState, amount: number) {
      const amt = Math.max(0, Math.round(amount));
      const actual = state.rules.allowNegativeCash ? amt : Math.min(Math.max(0, from.cash), amt);
      from.cash -= actual;
      to.cash += actual;
      if (actual > 0) {
        callbacks.fx(state, "cash_delta", { color: from.color, delta: -actual });
        callbacks.fx(state, "cash_delta", { color: to.color, delta: actual });
      }
      return actual;
    },
    movePlayer(player: PlayerState, steps: number) {
      callbacks.movePlayer(state, player, Math.trunc(steps), rng);
    },
    teleport(player: PlayerState, pos: number, triggerLand = false) {
      const n = state.board.length;
      const target = ((Math.trunc(pos) % n) + n) % n;
      state.rollPath = [player.pos, target];
      emit({ type: "PLAYER_MOVED", playerId: player.id, path: [player.pos, target] });
      player.pos = target;
      if (triggerLand) {
        callbacks.landOnCurrentTile(state, player, null, rng);
      }
    },
    sendToPrison(player: PlayerState) {
      callbacks.sendToPrison(state, player);
    },
    swapTiles(posA: number, posB: number) {
      const a = state.board[posA];
      const b = state.board[posB];
      if (!a || !b || posA === posB) return;
      const fields = [
        "title", "category", "kind", "companyType", "deck", "group",
        "baseCost", "baseBranchCost", "image",
        "owner", "stars", "monopoly", "pawnRounds", "inspectedRounds",
        "badge", "tint", "icon", "subtitle",
      ] as const;
      for (const f of fields) {
        const tmp = a[f];
        (a as unknown as Record<string, unknown>)[f] = b[f];
        (b as unknown as Record<string, unknown>)[f] = tmp;
      }
      // Update group membership indices so monopoly logic follows swapped tiles
      state.groups = state.groups.map((grp) =>
        grp.map((p) => (p === posA ? posB : p === posB ? posA : p)),
      );
    },
    addCard(player: PlayerState, key: InventoryCardKey, delta = 1) {
      player.cards[key] = Math.max(0, (player.cards[key] ?? 0) + delta);
    },
    hasModifier(modId: string) {
      return state.modifiers.some((m) => m.id === modId && m.rounds > 0);
    },
    addModifier(modId: string, title: string, rounds: number) {
      const existing = state.modifiers.find((m) => m.id === modId);
      if (existing) {
        existing.rounds = Math.max(existing.rounds, rounds);
      } else {
        state.modifiers.push({ id: modId, title, rounds });
      }
    },
    prompt(ui: Omit<LawPromptUI, "lawId">) {
      state.phase = "resolve";
      state.pending = {
        kind: "law_prompt",
        ui: {
          ...ui,
          lawId: law.id,
        },
      };
      callbacks.resetDeadline(state);
    },
    clearPending() {
      state.pending = null;
      if (state.phase === "resolve") {
        state.phase = "roll";
      }
    },
    finishLanding() {
      callbacks.finishLanding(state);
    },
    nextTurn() {
      callbacks.nextTurn(state, rng);
    },
    resetDeadline() {
      callbacks.resetDeadline(state);
    },
    randInt(min: number, max: number) {
      return rng.randInt(min, max);
    },
    pick<T>(items: readonly T[]) {
      return rng.pick(items);
    },
    shuffle<T>(items: readonly T[]) {
      return rng.shuffle(items);
    },
    now: nowMs(),
    fmt: fmtMoney,
  };
}

export function cancelBrokenLaw(
  state: GameState,
  lawId: string,
  lawTitle: string,
  hookName: string,
  reason: string,
  callbacks: EngineCallbacks,
) {
  const law = state.laws.find(l => l.id === lawId);
  const author = law && state.players.find(p => p.color === law.proposerColor && !p.lost);
  if (law?.paid && author) {
    callbacks.pay(state, author, law.paid);
    callbacks.note(state, "За сбой закона «" + law.title + "» игроку " + author.displayName + " возвращено " + fmtMoney(law.paid) + " ₽.", "law");
  }
  state.lawFault = { id: lawId, hook: hookName, reason: reason.slice(0, 200), version: state.version + 1 };
  state.laws = state.laws.filter((l) => l.id !== lawId);
  if (state.pending?.kind === "law_prompt" && state.pending.ui.lawId === lawId) {
    state.pending = null;
    if (state.phase === "resolve") state.phase = "roll";
  }
  callbacks.note(
    state,
    `⚖️ Закон «${lawTitle}» вызвал ошибку в ${hookName} (${reason.slice(0, 120)}) и был автоматически отменён.`,
    "law",
  );
}

const runtimes = new WeakMap<LawRecord, ReturnType<typeof compileLawHooks>>();

function runtimeFor(law: LawRecord) {
  let runtime = runtimes.get(law);
  if (!runtime) {
    try {
      runtime = law.spec ? { hooks: compileSpec(law.spec) as CompiledLawHooks, context: null, error: null }
      : law.effect && Object.hasOwn(effects, law.effect)
      ? { hooks: effects[law.effect] as CompiledLawHooks, context: null, error: null }
      : compileLawHooks(law.code, law.title);
    } catch (err) {
      runtime = {hooks:null,context:null,error:String(err)};
    }
    runtimes.set(law, runtime);
  }
  return runtime;
}

function checkpoint(state: GameState) {
  // Callers retain player, tile and law references while a hook runs.
  const refs = { players: [...state.players], board: [...state.board], laws: [...state.laws] };
  const backup = structuredClone(state);
  return () => {
    for (const key of ["players", "board", "laws"] as const) {
      refs[key].forEach((ref, i) => {
        const saved = backup[key][i];
        for (const name of Object.keys(ref)) if (!Object.hasOwn(saved, name)) Reflect.deleteProperty(ref, name);
        Object.assign(ref, saved);
      });
    }
    for (const key of Object.keys(state)) if (!Object.hasOwn(backup, key)) Reflect.deleteProperty(state, key);
    Object.assign(state, backup, refs);
  };
}

function assertJson(state: GameState) {
  JSON.stringify(state, (_key, value) => {
    if ((typeof value === "number" && !Number.isFinite(value)) || typeof value === "function" || typeof value === "symbol") {
      throw new Error("Недопустимое значение в состоянии партии.");
    }
    return value;
  });
}

/**
 * Safely invoke a single law's hook with full atomic rollback on any exception
 * or non-JSON mutation (GameError is re-thrown as an intentional domain error).
 */
export function runSingleLawHook<T = unknown>(
  state: GameState,
  law: LawRecord,
  hookName: LawHookName,
  buildArgs: (ctx: LawContext) => unknown[],
  me: PlayerState | null,
  callbacks: EngineCallbacks,
  rng: Rng = defaultRng,
  options?: { rethrow?: boolean },
): { ran: boolean; result: T | undefined; crashed: boolean; error?: string } {
  if (!law.spec && !law.effect && !law.code?.trim()) {
    return { ran: false, result: undefined, crashed: false };
  }
  const { hooks, context, error } = runtimeFor(law);
  if (error || !hooks) {
    if (options?.rethrow) throw new Error(error || "Ошибка компиляции закона.");
    cancelBrokenLaw(state, law.id, law.title, hookName, error || "ошибка компиляции", callbacks);
    return { ran: false, result: undefined, crashed: true, error: error || undefined };
  }
  const fn = hooks[hookName];
  if (typeof fn !== "function") {
    return { ran: false, result: undefined, crashed: false };
  }

  const restore = checkpoint(state);
  const rollbackEvents = eventCheckpoint();
  try {
    const ctx = buildLawContext(state, law, me, callbacks, rng);
    const args = buildArgs(ctx);
    const result = context ? invokeInSandbox<T>(context, fn, args) : fn(...args) as T;
    assertJson(state);
    return { ran: true, result, crashed: false };
  } catch (err) {
    restore();
    rollbackEvents();
    if (err instanceof GameError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (options?.rethrow) {
      throw new Error(`Ошибка в хуке ${hookName}: ${msg}`);
    }
    cancelBrokenLaw(state, law.id, law.title, hookName, msg, callbacks);
    return { ran: true, result: undefined, crashed: true, error: msg };
  }
}

export function sanitizeRules(raw: GameRules): GameRules {
  const clampInt = (v: unknown, def: number, min: number, max: number) => {
    const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : def;
    return Math.max(min, Math.min(max, n));
  };
  const clampNum = (v: unknown, def: number, min: number, max: number) => {
    const n = typeof v === "number" && Number.isFinite(v) ? v : def;
    return Math.max(min, Math.min(max, n));
  };
  return {
    diceCount: clampInt(raw.diceCount, DEFAULT_RULES.diceCount, 1, 6),
    diceSides: clampInt(raw.diceSides, DEFAULT_RULES.diceSides, 2, 100),
    moveDirection: raw.moveDirection === -1 ? -1 : 1,
    maxDoubles: clampInt(raw.maxDoubles, DEFAULT_RULES.maxDoubles, 1, 10),
    prisonMaxTries: clampInt(raw.prisonMaxTries, DEFAULT_RULES.prisonMaxTries, 1, 10),
    prisonPos: clampInt(raw.prisonPos, DEFAULT_RULES.prisonPos, 0, 39),
    startPos: clampInt(raw.startPos, DEFAULT_RULES.startPos, 0, 39),
    startBonus: clampInt(raw.startBonus, DEFAULT_RULES.startBonus, -20000, 50000),
    bailCost: clampInt(raw.bailCost, DEFAULT_RULES.bailCost, 0, 50000),
    taxAmount: clampInt(raw.taxAmount, DEFAULT_RULES.taxAmount, -20000, 50000),
    taxiAmount: clampInt(raw.taxiAmount, DEFAULT_RULES.taxiAmount, -20000, 50000),
    casinoBet: clampInt(raw.casinoBet, DEFAULT_RULES.casinoBet, 0, 50000),
    casinoSides: clampInt(raw.casinoSides, DEFAULT_RULES.casinoSides, 2, 20),
    casinoMaxPicks: clampInt(raw.casinoMaxPicks, DEFAULT_RULES.casinoMaxPicks, 1, 10),
    casinoPool: clampInt(raw.casinoPool, DEFAULT_RULES.casinoPool, 0, 100000),
    auctionStep: clampInt(raw.auctionStep, DEFAULT_RULES.auctionStep, 10, 10000),
    auctionStartRatio: clampNum(raw.auctionStartRatio, DEFAULT_RULES.auctionStartRatio, 0, 3),
    maxStars: clampInt(raw.maxStars, DEFAULT_RULES.maxStars, 0, 10),
    buildPerTurn: clampInt(raw.buildPerTurn, DEFAULT_RULES.buildPerTurn, 0, 99),
    requireMonopolyToBuild: Boolean(raw.requireMonopolyToBuild),
    evenBuilding: Boolean(raw.evenBuilding),
    allowBuildTypes: Array.isArray(raw.allowBuildTypes) && raw.allowBuildTypes.length
      ? raw.allowBuildTypes.filter((t): t is "street" | "oil" | "utility" => t === "street" || t === "oil" || t === "utility")
      : ["street"],
    branchSellRatio: clampNum(raw.branchSellRatio, DEFAULT_RULES.branchSellRatio, 0, 2),
    pawnRounds: clampInt(raw.pawnRounds, DEFAULT_RULES.pawnRounds, 1, 100),
    pawnPayoutRatio: clampNum(raw.pawnPayoutRatio, DEFAULT_RULES.pawnPayoutRatio, 0, 2),
    unpawnRatio: clampNum(raw.unpawnRatio, DEFAULT_RULES.unpawnRatio, 0, 3),
    cheapUnpawnRatio: clampNum(raw.cheapUnpawnRatio, DEFAULT_RULES.cheapUnpawnRatio, 0, 2),
    oilRents: Array.isArray(raw.oilRents) && raw.oilRents.length >= 2
      ? raw.oilRents.map((n) => clampInt(n, 0, 0, 100000))
      : [...DEFAULT_RULES.oilRents],
    utilityMultipliers: Array.isArray(raw.utilityMultipliers) && raw.utilityMultipliers.length >= 2
      ? raw.utilityMultipliers.map((n) => clampInt(n, 0, 0, 10000))
      : [...DEFAULT_RULES.utilityMultipliers],
    loanAmounts: Array.isArray(raw.loanAmounts) && raw.loanAmounts.length > 0
      ? raw.loanAmounts.map((n) => clampInt(n, 1000, 100, 100000))
      : [...DEFAULT_RULES.loanAmounts],
    loanInterestPercent: clampInt(raw.loanInterestPercent, DEFAULT_RULES.loanInterestPercent, -50, 300),
    loanRounds: clampInt(raw.loanRounds, DEFAULT_RULES.loanRounds, 1, 50),
    maxTradesPerTurn: clampInt(raw.maxTradesPerTurn, DEFAULT_RULES.maxTradesPerTurn, 0, 20),
    allowTradeBuiltGroups: Boolean(raw.allowTradeBuiltGroups),
    lawCost: clampInt(raw.lawCost, DEFAULT_RULES.lawCost, 0, 50000),
    lawCooldownRounds: clampInt(raw.lawCooldownRounds, DEFAULT_RULES.lawCooldownRounds, 0, 20),
    maxActiveLaws: clampInt(raw.maxActiveLaws, DEFAULT_RULES.maxActiveLaws, 1, 10),
    allowNegativeCash: Boolean(raw.allowNegativeCash),
    boardTheme: typeof raw.boardTheme === "string" ? raw.boardTheme.slice(0, 40) : "default",
  };
}

type PriceTarget = { tile?: BoardTile; player?: PlayerState; picksCount?: number; principal?: number; diceSum?: number };
type PriceCalculator = (kind: PriceKind, baseAmount: number, target: PriceTarget) => number;
type Landing = { player: PlayerState; diceSum: number | null };

export function applyPriceHooks(
  state: GameState,
  kind: PriceKind,
  baseAmount: number,
  target: PriceTarget,
  callbacks: EngineCallbacks,
  rng: Rng = defaultRng,
  rethrow = false,
): number {
  let value = baseAmount;
  for (const law of [...state.laws]) {
    const res = runSingleLawHook<unknown>(
      state,
      law,
      "modifyPrice",
      (ctx) => [kind, value, target, ctx],
      target.player ?? null,
      callbacks,
      rng,
      { rethrow },
    );
    if (res.ran && !res.crashed && typeof res.result === "number" && Number.isFinite(res.result)) {
      value = Math.round(res.result);
    }
  }
  return value;
}

export function recomputeDerivedState(
  state: GameState,
  callbacks: EngineCallbacks,
  rng: Rng = defaultRng,
  rethrow = false,
  landing?: Landing,
): void {
  // 1. Recompute effective rules from baseRules + active laws' modifyRules hooks
  let effectiveRules: GameRules = structuredClone(state.baseRules);
  for (const law of [...state.laws]) {
    const draft = structuredClone(effectiveRules);
    const res = runSingleLawHook<unknown>(
      state,
      law,
      "modifyRules",
      (ctx) => [draft, ctx],
      null,
      callbacks,
      rng,
      { rethrow },
    );
    if (res.ran && !res.crashed) {
      effectiveRules = res.result && typeof res.result === "object" ? { ...draft, ...res.result } : draft;
    }
  }
  state.rules = sanitizeRules(effectiveRules);

  // A board refresh calculates over 170 prices. Share one rollback point across
  // those calls, falling back to per-hook checks only to isolate a faulty law.
  const pricing = state.laws.filter((law) => runtimeFor(law).hooks?.modifyPrice);
  if (!pricing.length) {
    recomputePrices(state, (_kind, amount) => Math.max(0, amount), landing);
    return;
  }
  const restore = checkpoint(state);
  const rollbackEvents = eventCheckpoint();
  let active: LawRecord | undefined;
  try {
    // Native price rules read storage only, so one context per law is enough.
    const native = new Map(pricing.filter(law=>law.spec).map(law=>[law,buildLawContext(state,law,null,callbacks,rng)]));
    recomputePrices(state, (kind, amount, target) => {
      for (const law of pricing) {
        active = law;
        const { hooks, context } = runtimeFor(law);
        const ctx = native.get(law) ?? buildLawContext(state, law, target.player ?? null, callbacks, rng);
        const fn = hooks!.modifyPrice!;
        const price = context ? invokeInSandbox(context, fn, [kind, amount, target, ctx]) : fn(kind, amount, target, ctx);
        active = undefined;
        if (typeof price === "number" && Number.isFinite(price)) amount = Math.round(price);
      }
      return Math.max(0, amount);
    }, landing);
    assertJson(state);
  } catch (err) {
    restore();
    rollbackEvents();
    if (rethrow || err instanceof GameError) throw err;
    for (const law of pricing) runtimes.delete(law);
    const failed = active ?? (pricing.length === 1 ? pricing[0] : undefined);
    if (failed) {
      cancelBrokenLaw(state, failed.id, failed.title, "modifyPrice", String(err), callbacks);
      return recomputeDerivedState(state, callbacks, rng, rethrow, landing);
    }
    recomputePrices(state, (kind, amount, target) =>
      Math.max(0, applyPriceHooks(state, kind, amount, target, callbacks, rng)), landing);
    if (pricing.some((law) => !state.laws.includes(law))) recomputeDerivedState(state, callbacks, rng, rethrow, landing);
  }
}

function recomputePrices(state: GameState, price: PriceCalculator, landing?: Landing): void {
  const hasBlackFriday = state.modifiers.some((m) => m.id === "black_friday" && m.rounds > 0);
  const hasRentSurge = state.modifiers.some((m) => m.id === "rent_surge" && m.rounds > 0);

  // 2. Recompute monopolies across groups
  for (const tile of state.board) {
    tile.monopoly = false;
  }
  for (const group of state.groups) {
    const members = group.map((pos) => state.board[pos]).filter((t): t is BoardTile => Boolean(t));
    if (members.length === 0) continue;
    const firstOwner = members[0].owner;
    const isMono = firstOwner !== null && members.every((m) => m.owner === firstOwner);
    for (const tile of members) {
      tile.monopoly = isMono;
    }
  }

  // 3. Recompute prices & rents on every tile
  for (const tile of state.board) {
    if (tile.kind !== "company") {
      tile.purchasePrice = 0;
      tile.branchCost = 0;
      tile.branchSellPrice = 0;
      tile.pawnPayout = 0;
      tile.unpawnPrice = 0;
      tile.cheapUnpawnPrice = 0;
      tile.rent = 0;
      continue;
    }

    // Supply landing context only for the destination. Prices on the board already include law effects.
    const target = landing?.player.pos === tile.pos
      ? { tile, player: landing.player, diceSum: landing.diceSum ?? undefined }
      : { tile };
    let purchase = tile.baseCost;
    if (hasBlackFriday) purchase = Math.floor((purchase * 3) / 4);
    tile.purchasePrice = price("purchase", purchase, target);

    const branchBase = tile.baseBranchCost > 0 ? tile.baseBranchCost : Math.round((250 * tile.pos) / 300) * 100;
    tile.branchCost = price("branch", branchBase, { tile });
    tile.branchSellPrice = price("branch_sell", Math.floor(tile.branchCost * state.rules.branchSellRatio), { tile });
    tile.pawnPayout = price("pawn", Math.floor(tile.baseCost * state.rules.pawnPayoutRatio), { tile });

    let unpawn = Math.floor(tile.baseCost * state.rules.unpawnRatio);
    if (hasBlackFriday) unpawn = Math.floor((unpawn * 3) / 4);
    tile.unpawnPrice = price("unpawn", unpawn, { tile });

    const cheapUnpawn = Math.floor(tile.baseCost * state.rules.cheapUnpawnRatio);
    tile.cheapUnpawnPrice = price("cheap_unpawn", cheapUnpawn, { tile });

    // Base rent calculation
    let baseRent = 0;
    if (tile.owner !== null && tile.pawnRounds === 0) {
      const groupMembers =
        tile.group !== null && state.groups[tile.group]
          ? state.groups[tile.group].map((pos) => state.board[pos]).filter(Boolean)
          : [tile];
      const ownedCount = groupMembers.filter((m) => m.owner === tile.owner).length;

      if (tile.companyType === "oil") {
        const table = state.rules.oilRents;
        baseRent = table[Math.min(ownedCount, table.length - 1)] ?? 0;
      } else if (tile.companyType === "utility") {
        const table = state.rules.utilityMultipliers;
        baseRent = table[Math.min(ownedCount, table.length - 1)] ?? 0;
      } else {
        baseRent = Math.floor(tile.baseCost / 10) * Math.pow(2, tile.stars + (tile.monopoly ? 1 : 0));
      }
      if (hasRentSurge && tile.companyType !== "utility") {
        baseRent = Math.floor((baseRent * 3) / 2);
      }
      // For utility, tile.rent stores the effective multiplier (e.g. 100 or 250) for UI display;
      // actual charge at landing multiplies by diceSum before modifyPrice!
      tile.rent =
        tile.companyType === "utility"
          ? Math.max(0, baseRent)
          : price("rent", baseRent, target);
    } else if (tile.owner === null) {
      tile.rent = tile.companyType === "street" ? Math.floor(tile.baseCost / 10) : 0;
    } else {
      tile.rent = 0;
    }
  }

  // 4. Recompute player asset totals
  for (const player of state.players) {
    let assets = 0;
    for (const tile of state.board) {
      if (tile.owner === player.color) {
        assets += tile.baseCost + tile.stars * tile.branchCost;
      }
    }
    player.assets = assets;
  }

  // 5. Recompute loan options & casino payouts for UI
  state.loanOptions = state.rules.loanAmounts.map((principal) => {
    const baseDebt = Math.floor((principal * (100 + state.rules.loanInterestPercent)) / 100);
    const debt = price("loan_debt", baseDebt, { principal });
    return { amount: principal, debt, rounds: state.rules.loanRounds };
  });

  const payouts: Record<string, number> = {};
  for (let n = 1; n <= state.rules.casinoMaxPicks; n++) {
    const basePayout = Math.floor(state.rules.casinoPool / n);
    payouts[String(n)] = price("casino_payout", basePayout, { picksCount: n });
  }
  state.casinoPayouts = payouts;
}
