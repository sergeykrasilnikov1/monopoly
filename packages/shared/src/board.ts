import rawCells from "./data/cells.json" with { type: "json" };
import type { BoardTile, CompanyType, DeckName, GameRules, PlayerState, TileEdge, TileKind } from "./types.js";

export const ALLOWED_TIMEOUTS = [0, 30, 60, 90, 120, 180] as const;
export const DEFAULT_AVATAR_URL = "/images/svg/default-avatar.svg";

export const PLAYER_COLORS = [
  "#ff8fa3", // 0: coral pink
  "#4ade80", // 1: emerald mint
  "#38bdf8", // 2: sky cyan
  "#c084fc", // 3: violet
  "#fbbf24", // 4: amber gold
] as const;

export const GROUP_COLORS: Record<number, { bg: string; text: string }> = {
  0: { bg: "#dc8da7", text: "#1a1f24" },
  1: { bg: "#adb9c4", text: "#1a1f24" },
  2: { bg: "#415967", text: "#fff7eb" },
  3: { bg: "#df8d73", text: "#1a1f24" },
  4: { bg: "#dfaa70", text: "#1a1f24" },
  5: { bg: "#d6ca72", text: "#1a1f24" },
  6: { bg: "#85c58c", text: "#1a1f24" },
  7: { bg: "#69beb3", text: "#1a1f24" },
  8: { bg: "#85acdf", text: "#1a1f24" },
  9: { bg: "#ba90d1", text: "#1a1f24" },
};

export const INITIAL_GROUPS: number[][] = [
  [1, 3],
  [12, 28],
  [5, 15, 25, 35],
  [6, 8, 9],
  [11, 13, 14],
  [16, 18, 19],
  [21, 23, 24],
  [26, 27, 29],
  [31, 32, 34],
  [37, 39],
];

export const UTILITY_POSITIONS = new Set([12, 28]);
export const OIL_POSITIONS = [5, 15, 25, 35];
export const NEWS_POSITIONS = new Set([7, 22, 38]);

const SPECIAL_KINDS: Record<number, TileKind> = {
  0: "start",
  4: "tax",
  10: "visit",
  20: "casino",
  30: "prison",
  36: "taxi",
};

export const TILE_SVG_IMAGES = [
  "rospil.svg", "5ka.svg", "gosuslugi.svg", "magnit.svg", "fns.svg",
  "tatneft.svg", "tinkoff.svg", "pochta_rossii_v.svg", "alfabank.svg", "sber.svg",
  "zek.svg", "rutube.svg", "mundfish.svg", "vk.svg", "dzen.svg",
  "rosneft.svg", "baltika.svg", "gosuslugi.svg", "stariy_melnik.svg", "juguli.svg",
  "cazino.svg", "s7.svg", "pochta_rossii_v.svg", "russia.svg", "aeroflot.svg",
  "lukoil.svg", "terem.svg", "ebidoebi.svg", "wargaming.svg", "dodo.svg",
  "police.svg", "citylink.svg", "mvideo.svg", "gosuslugi.svg", "dns.svg",
  "gazprom.svg", "1c.svg", "kprf.svg", "pochta_rossii.svg", "edinaya_russia.svg",
] as const;

export const DEFAULT_RULES: GameRules = {
  diceCount: 2,
  diceSides: 6,
  moveDirection: 1,
  maxDoubles: 3,
  prisonMaxTries: 3,
  prisonPos: 10,
  startPos: 0,
  startBonus: 2000,
  bailCost: 1000,
  taxAmount: 2000,
  taxiAmount: 1000,
  casinoBet: 1000,
  casinoSides: 6,
  casinoMaxPicks: 3,
  casinoPool: 6000,
  auctionStep: 100,
  auctionStartRatio: 0.5,
  maxStars: 5,
  buildPerTurn: 1,
  requireMonopolyToBuild: true,
  evenBuilding: true,
  allowBuildTypes: ["street"],
  branchSellRatio: 0.5,
  pawnRounds: 15,
  pawnPayoutRatio: 0.5,
  unpawnRatio: 0.6,
  cheapUnpawnRatio: 0.3,
  oilRents: [0, 250, 500, 1000, 2000],
  utilityMultipliers: [0, 100, 250],
  loanAmounts: [1000, 2000, 3000, 5000],
  loanInterestPercent: 20,
  loanRounds: 5,
  maxTradesPerTurn: 3,
  allowTradeBuiltGroups: false,
  lawCost: 2000,
  lawCooldownRounds: 3,
  maxActiveLaws: 3,
  allowNegativeCash: false,
  boardTheme: "default",
};

export function tileCoords(pos: number): { row: number; col: number; edge: TileEdge } {
  if (pos <= 10) return { row: 1, col: pos + 1, edge: "top" };
  if (pos <= 20) return { row: pos - 9, col: 11, edge: pos < 20 ? "right" : "bottom" };
  if (pos <= 30) return { row: 11, col: 31 - pos, edge: "bottom" };
  return { row: 41 - pos, col: 1, edge: "left" };
}

export function getTileImageUrl(tile: Pick<BoardTile, "pos" | "image">): string {
  const defaultImg = `/images/svg/${TILE_SVG_IMAGES[tile.pos] ?? "gosuslugi.svg"}`;
  if (!tile.image.startsWith("/images/svg/")) return defaultImg;
  if (tile.image === "/images/svg/pochta_rossii.svg" && (tile.pos === 7 || tile.pos === 22)) {
    return "/images/svg/pochta_rossii_v.svg";
  }
  return tile.image;
}

export function countPlayerCards(player: Pick<PlayerState, "jailCards" | "cards">): number {
  return (
    player.jailCards +
    (player.cards.rent_immunity ?? 0) +
    (player.cards.subsidy_branch ?? 0) +
    (player.cards.cheap_unpawn ?? 0) +
    (player.cards.inspection ?? 0)
  );
}

export function createInitialBoard(rules: GameRules = DEFAULT_RULES): BoardTile[] {
  const groupByPos = new Map<number, number>();
  INITIAL_GROUPS.forEach((group, idx) => {
    for (const pos of group) groupByPos.set(pos, idx);
  });

  const sorted = [...(rawCells as Array<{ position: number; title: string; category: string; cost?: number }>)]
    .sort((a, b) => a.position - b.position);

  return sorted.map((entry) => {
    const pos = entry.position;
    const group = groupByPos.get(pos) ?? null;
    const kind: TileKind = SPECIAL_KINDS[pos] ?? (group !== null ? "company" : "chance");

    let companyType: CompanyType | null = null;
    if (kind === "company") {
      if (OIL_POSITIONS.includes(pos)) companyType = "oil";
      else if (UTILITY_POSITIONS.has(pos)) companyType = "utility";
      else companyType = "street";
    }

    const deck: DeckName | null = kind === "chance" ? (NEWS_POSITIONS.has(pos) ? "news" : "gosuslugi") : null;
    const baseCost = kind === "company" ? (entry.cost ?? 0) : 0;
    const baseBranchCost = companyType === "street" ? Math.round((250 * pos) / 300) * 100 : 0;
    const coords = tileCoords(pos);

    return {
      pos,
      title: entry.title,
      category: entry.category,
      kind,
      companyType,
      deck,
      group,
      baseCost,
      baseBranchCost,
      image: `/images/svg/${TILE_SVG_IMAGES[pos]}`,
      row: coords.row,
      col: coords.col,
      edge: coords.edge,
      owner: null,
      monopoly: false,
      stars: 0,
      pawnRounds: 0,
      inspectedRounds: 0,
      purchasePrice: baseCost,
      branchCost: baseBranchCost,
      branchSellPrice: Math.floor(baseBranchCost * rules.branchSellRatio),
      pawnPayout: Math.floor(baseCost * rules.pawnPayoutRatio),
      unpawnPrice: Math.floor(baseCost * rules.unpawnRatio),
      cheapUnpawnPrice: Math.floor(baseCost * rules.cheapUnpawnRatio),
      rent: kind === "company" ? Math.floor(baseCost / 10) : 0,
      badge: null,
      tint: null,
      icon: null,
      subtitle: null,
    };
  });
}

export function fmtMoney(value: number): string {
  return Math.trunc(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}
