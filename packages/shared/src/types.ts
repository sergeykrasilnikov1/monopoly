import type { LawSpec } from "@govnopoly/laws";
export type TileKind =
  | "start"
  | "company"
  | "tax"
  | "visit"
  | "casino"
  | "prison"
  | "taxi"
  | "chance"
  | "custom";

export type CompanyType = "street" | "oil" | "utility";
export type DeckName = "gosuslugi" | "news";
export type TileEdge = "top" | "right" | "bottom" | "left";
export type InventoryCardKey = "rent_immunity" | "subsidy_branch" | "cheap_unpawn" | "inspection";

export type GamePhase = "lobby" | "order" | "roll" | "resolve" | "auction" | "finished";

export interface GameRules {
  diceCount: number;
  diceSides: number;
  moveDirection: 1 | -1;
  maxDoubles: number;
  prisonMaxTries: number;
  prisonPos: number;
  startPos: number;
  startBonus: number;
  bailCost: number;
  taxAmount: number;
  taxiAmount: number;
  casinoBet: number;
  casinoSides: number;
  casinoMaxPicks: number;
  casinoPool: number;
  auctionStep: number;
  auctionStartRatio: number;
  maxStars: number;
  buildPerTurn: number;
  requireMonopolyToBuild: boolean;
  evenBuilding: boolean;
  allowBuildTypes: CompanyType[];
  branchSellRatio: number;
  pawnRounds: number;
  pawnPayoutRatio: number;
  unpawnRatio: number;
  cheapUnpawnRatio: number;
  oilRents: number[];
  utilityMultipliers: number[];
  loanAmounts: number[];
  loanInterestPercent: number;
  loanRounds: number;
  maxTradesPerTurn: number;
  allowTradeBuiltGroups: boolean;
  lawCost: number;
  lawCooldownRounds: number;
  maxActiveLaws: number;
  allowNegativeCash: boolean;
  boardTheme: string;
}

export interface BoardTile {
  pos: number;
  title: string;
  category: string;
  kind: TileKind;
  companyType: CompanyType | null;
  deck: DeckName | null;
  group: number | null;
  baseCost: number;
  baseBranchCost: number;
  image: string;
  row: number;
  col: number;
  edge: TileEdge;
  // Live state
  owner: number | null;
  stars: number;
  monopoly: boolean;
  pawnRounds: number;
  inspectedRounds: number;
  // Computed effective values (always synced from rules + active laws)
  purchasePrice: number;
  branchCost: number;
  branchSellPrice: number;
  pawnPayout: number;
  unpawnPrice: number;
  cheapUnpawnPrice: number;
  rent: number;
  // Visual overrides that backend laws can set directly without writing JS
  badge: string | null;
  tint: string | null;
  icon: string | null;
  subtitle: string | null;
}

export interface LoanState {
  principal: number;
  debt: number;
  rounds: number;
}

export interface PlayerState {
  id: number;
  username: string;
  displayName: string;
  avatar: string | null;
  color: number;
  cash: number;
  assets: number;
  pos: number;
  inPrison: boolean;
  prisonTries: number;
  jailCards: number;
  cards: Record<InventoryCardKey, number>;
  vetoTokens: number;
  loan: LoanState | null;
  frozen: boolean;
  lost: boolean;
  buildsUsedThisTurn: number;
  isBot: boolean;
  // Optional visual flair set by laws (without touching username)
  badge: string | null;
  tint: string | null;
}

export interface OrderState {
  candidates: number[];
  pending: number[];
  rolls: Record<string, number>;
}

export interface TradeTerms {
  cash: number;
  cells: number[];
  jailCards: number;
  cards: Partial<Record<InventoryCardKey, number>>;
}

export interface TradeOffer {
  from: number;
  to: number;
  give: TradeTerms;
  take: TradeTerms;
}

export interface GlobalModifier {
  id: string;
  title: string;
  rounds: number;
}

export interface LastEventBanner {
  id: number;
  deck: DeckName | "law";
  deckLabel: string;
  title: string;
  text: string;
  player: string;
  color: number;
}

export interface FXEvent {
  id: string;
  type: "confetti" | "shake" | "toast" | "banner" | "flash_tile" | "cash_delta" | "sound";
  payload: Record<string, unknown>;
}

export interface LawUIButton {
  label: string;
  action: string;
  payload?: Record<string, unknown>;
  variant?: "primary" | "secondary" | "danger" | "gold";
  disabled?: boolean;
  icon?: string;
}

export interface LawPromptUI {
  lawId: string;
  title: string;
  description?: string;
  accent?: "violet" | "emerald" | "amber" | "rose" | "sky" | "gold";
  icon?: string;
  /** Player color expected to act; null/undefined means the current player */
  actorColor?: number | null;
  buttons?: LawUIButton[];
  pickTile?: {
    action: string;
    allowedPos?: number[];
    label?: string;
  };
  pickPlayer?: {
    action: string;
    allowedColors?: number[];
    label?: string;
  };
  data?: Record<string, unknown>;
}

export interface LawPlan {
  spec?: LawSpec;
  preparedId?: string;
  compatibility?: string;
  paid?: number;
  id: string;
  title: string;
  summary: string;
  drawback: string;
  rounds: number;
  estimatedSeconds: number;
  prompt: string;
  presetId?: string;
}

export const LAW_EFFECTS = ["goldenDice", "wheel", "rent", "reverse", "discount"] as const;
export type LawEffect = (typeof LAW_EFFECTS)[number];

export function isLawEffect(value: unknown): value is LawEffect {
  return LAW_EFFECTS.some(effect => effect === value);
}

export interface LawRecord extends LawPlan {
  effect?: LawEffect;
  code: string;
  uiCode: string;
  uiCompiled: string;
  css: string;
  storage: Record<string, unknown>;
  proposerColor: number;
  createdAt: number;
}

export interface LawLibraryItem {
  id: string; title: string; summary: string; rounds: number; uses: number;
  favorite: boolean; rating: number; votes: number; myRating: number; mine: boolean; createdAt: number;
}
export interface LawPreview {
  modelCalls: number;
  plan: LawPlan;
  source: "local" | "model" | "cache" | "custom" | "preset";
  timing: Record<string, number>;
  warnings: string[];
}
export interface SavedLawPreset {
  spec?: LawSpec;
  id: string;
  title: string;
  summary: string;
  drawback: string;
  rounds: number;
  prompt: string;
  effect?: LawEffect;
  code: string;
  uiCode: string;
  uiCompiled: string;
  css: string;
  uses: number;
  createdAt: number;
}

export type PendingAction =
  | { kind: "purchase"; cell: number; amount: number }
  | { kind: "rent"; cell: number; amount: number; ownerColor: number }
  | { kind: "tax" | "taxi"; amount: number }
  | { kind: "casino" }
  | { kind: "prison_fine"; amount: number; diceSum: number }
  | { kind: "loan_repay"; amount: number }
  | {
      kind: "chance";
      deck: DeckName;
      effect: "cash" | "repair" | "collect_all" | "pay_all";
      amount: number;
      perPlayer?: number;
      eventTitle: string;
      eventReceived: string;
      eventSettled: string;
    }
  | { kind: "risk_choice"; safeCost: number; riskAmount: number; eventTitle: string }
  | { kind: "flight_choice"; eventTitle: string }
  | { kind: "swap_choice"; targets: number[]; eventTitle: string }
  | {
      kind: "auction";
      cell: number;
      price: number;
      step: number;
      bidder: number;
      remaining: number[];
      leader: number | null;
    }
  | {
      kind: "law_vote";
      plan: LawPlan;
      proposer: number;
      votes: Record<string, "yes" | "no">;
    }
  | {
      kind: "law_implementing";
      plan: LawPlan;
      proposer: number;
      yes: number;
      no: number;
      startedAt: number;
      attempt?: number;
      stage?: string;
    }
  | {
      kind: "law_prompt";
      ui: LawPromptUI;
    };

export interface LogEntry {
  id: number;
  text: string;
  authorName?: string;
  authorColor?: number;
  kind?: "system" | "chat" | "law" | "event";
  ts: number;
}

export type GameEvent =
  | { type: "DICE_ROLLED"; playerId: number; dice: number[] }
  | { type: "PLAYER_MOVED"; playerId: number; path: number[] }
  | { type: "PASSED_START"; playerId: number; bonus: number }
  | { type: "RENT_PAID"; playerId: number; ownerColor: number; cell: number; amount: number }
  | { type: "COMPANY_BOUGHT"; playerId: number; cell: number; price: number }
  | { type: "LAW_ACTIVATED"; lawId: string }
  | { type: "TURN_ENDED"; color: number; nextColor: number }
  | { type: "EFFECT"; effect: FXEvent };

export interface GameState {
  /** Transient batch for this committed version. Snapshots need no history. */
  events?: GameEvent[];
  eventBaseVersion?: number;
  roomId: number;
  roomName: string;
  creatorId: number;
  capacity: number;
  turnTimeout: number;
  fastMode: boolean;
  aiLawsEnabled: boolean;

  version: number;
  revision: number;
  started: boolean;
  phase: GamePhase;
  round: number;
  turn: number;
  countDoubles: number;
  countDeals: number;
  turnDeadline: number | null;
  serverTime: number;
  winner: string | null;

  baseRules: GameRules;
  rules: GameRules;
  board: BoardTile[];
  groups: number[][];
  players: PlayerState[];
  finalPlayers: PlayerState[] | null;

  order: OrderState | null;
  pending: PendingAction | null;
  trade: TradeOffer | null;
  modifiers: GlobalModifier[];
  decks: Record<DeckName, number[]>;
  lastEvent: LastEventBanner | null;

  dice: number[] | null;
  rollId: number;
  rollAt: number;
  rollPlayerId: number | null;
  rollPath: number[];

  laws: LawRecord[];
  lawFault?: { id: string; hook: string; reason: string; version: number };
  lawCooldowns: Record<string, number>;
  /** Shared scratchpad plus per-law isolated storage lives in law.storage */
  lawData: Record<string, unknown>;
  /** Ephemeral visual effects emitted by the latest transition */
  fx: FXEvent[];
  log: LogEntry[];

  // Computed convenience for UI
  loanOptions: Array<{ amount: number; debt: number; rounds: number }>;
  casinoPayouts: Record<string, number>;
}

export type PublicGameState = Omit<GameState, "decks"> & { decks: Record<DeckName, []> };
export type { GameAction } from "./transport.js";

export interface UserSummary {
  id: number;
  username: string;
  avatar: string | null;
  fullAnimation: boolean;
}

export interface RoomSummary {
  id: number;
  name: string;
  creatorId: number;
  capacity: number;
  turnTimeout: number;
  aiLawsEnabled: boolean;
  started: boolean;
  phase: GamePhase;
  winner: string | null;
  players: Array<{ id: number; name: string; color: number; isBot: boolean; lost: boolean }>;
  createdAt: number;
}
