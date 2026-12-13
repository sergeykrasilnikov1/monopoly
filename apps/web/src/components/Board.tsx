import { BoardEffectsLayer } from "../laws/BoardEffectsLayer";
import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  GROUP_COLORS,
  PLAYER_COLORS,
  getTileImageUrl,
  type BoardTile,
  type PublicGameState,
  type PlayerState,
} from "@govnopoly/shared";

import type { AnimationFrame } from "../lib/animationDirector";
import { DiceStage } from "../dice/Dice";
import type { Skin } from "../dice/paint";

interface BoardProps {
  skin: Skin;
  state: PublicGameState;
  me: PlayerState | null;
  highlightedGroup: number | null;
  targetableTiles: Set<number>;
  tradeGiveSet: Set<number>;
  tradeTakeSet: Set<number>;
  tradeSelectableSet: Set<number>;
  flashingTiles: Record<number, string>;
  shaking: boolean;
  animation: AnimationFrame;
  animate: boolean;
  onTileClick: (tile: BoardTile) => void;
  children: React.ReactNode;
  boardOverlay?: React.ReactNode;
}

export function Board({
  state,
  me,
  skin,
  highlightedGroup,
  targetableTiles,
  tradeGiveSet,
  tradeTakeSet,
  tradeSelectableSet,
  flashingTiles,
  shaking,
  animation,
  animate,
  onTileClick,
  children,
  boardOverlay,
}: BoardProps) {
  const boardRef = useRef<HTMLDivElement>(null);
  const { positions, start, showSingle } = animation;
  const current = state.players.find((p) => p.color === state.turn);
  const yourTurn = state.phase === "order" ? "Ваш бросок" : "Ваш ход";
  const who =
    state.winner ||
    (!state.started ? "Ждём игроков" : current && current.id === me?.id ? yourTurn : (current?.displayName ?? "Игра"));
  const livingPlayers = useMemo(() => state.players.filter((p) => !p.lost), [state.players]);
  const [cells, setCells] = useState<Map<number, { x: number; y: number; r: number }>>(new Map());
  useLayoutEffect(() => {
    const board = boardRef.current!;
    function measure() {
      const next = new Map<number, { x: number; y: number; r: number }>();
      board.querySelectorAll<HTMLButtonElement>(".board-tile").forEach((el) => {
        next.set(Number(el.dataset.pos), {
          x: el.offsetLeft + el.offsetWidth / 2,
          y: el.offsetTop + el.offsetHeight / 2,
          r: Math.min(el.offsetWidth, el.offsetHeight) * 0.25,
        });
      });
      setCells(next);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    measure();
    return () => observer.disconnect();
  }, []);
  const pawnCoords = useMemo(() => {
    const next = new Map<number, { x: number; y: number }>();
    const groups = new Map<number, PlayerState[]>();
    for (const p of livingPlayers) {
      const pos = positions[p.id] ?? p.pos;
      const group = groups.get(pos) ?? [];
      group.push(p);
      groups.set(pos, group);
    }
    for (const [pos, group] of groups) {
      const cell = cells.get(pos);
      if (!cell) continue;
      const radius = group.length === 1 ? 0 : cell.r;
      group.forEach((p, i) => {
        const angle = (i * 2 * Math.PI) / group.length;
        next.set(p.id, { x: cell.x + radius * Math.cos(angle), y: cell.y + radius * Math.sin(angle) });
      });
    }
    return next;
  }, [cells, livingPlayers, positions]);

  const dimForTrade = tradeGiveSet.size > 0 || tradeTakeSet.size > 0;

  const tiles = useMemo(
    () =>
      state.board.map((tile) => {
        const isCorner = tile.pos === 0 || tile.pos === 10 || tile.pos === 20 || tile.pos === 30;
        const groupPalette = tile.group !== null ? GROUP_COLORS[tile.group] : null;
        const ownerColor = tile.owner !== null ? PLAYER_COLORS[tile.owner] : undefined;
        const isHighlighted = highlightedGroup !== null && tile.group === highlightedGroup;
        const isTarget = targetableTiles.has(tile.pos);
        const inTradeGive = tradeGiveSet.has(tile.pos);
        const inTradeTake = tradeTakeSet.has(tile.pos);
        const isTradeSelectable = tradeSelectableSet.has(tile.pos);
        const flashColor = flashingTiles[tile.pos];
        const isDimmed = dimForTrade && !inTradeGive && !inTradeTake;

        let priceLabel: string | null = null;
        if (tile.kind === "company") {
          if (tile.owner !== null && tile.companyType === "utility") {
            priceLabel = tile.pawnRounds > 0 ? "0₽" : `×${tile.rent}`;
          } else {
            const num = tile.owner !== null ? tile.rent : tile.purchasePrice;
            priceLabel = `${num}₽`;
          }
        }

        return (
          <button
            key={tile.pos}
            type="button"
            data-pos={tile.pos}
            data-kind={tile.kind}
            data-edge={tile.edge}
            data-pawn={tile.pawnRounds > 0 ? "true" : "false"}
            onClick={() => onTileClick(tile)}
            title={`${tile.title}${tile.pawnRounds ? ` · залог (${tile.pawnRounds} кр.)` : ""}${tile.inspectedRounds ? ` · проверка (${tile.inspectedRounds} кр.)` : ""}`}
            style={{
              gridArea: `${tile.row} / ${tile.col}`,
              backgroundColor: tile.tint || ownerColor || "#fffefa",
              boxShadow: flashColor
                ? `inset 0 0 0 3px ${flashColor}, 0 0 18px ${flashColor}`
                : inTradeGive
                  ? "inset 0 0 0 3px #34d399, 0 0 14px #34d399"
                  : inTradeTake
                    ? "inset 0 0 0 3px #38bdf8, 0 0 14px #38bdf8"
                    : isTarget
                      ? "inset 0 0 0 3px #fbbf24, 0 0 16px #fbbf24aa"
                      : isHighlighted
                        ? "inset 0 0 0 3px #ffd585, 0 0 12px #ffd585aa"
                        : isTradeSelectable
                          ? "inset 0 0 0 2px #4ade80"
                          : undefined,
              zIndex: isTarget || inTradeGive || inTradeTake || isHighlighted ? 8 : 1,
              filter: isDimmed ? "brightness(0.5) saturate(0.6)" : undefined,
            }}
            className={`board-tile relative inline-flex items-center justify-center min-w-0 min-h-0 p-0 cursor-pointer duration-150 focus-visible:outline-2 focus-visible:outline-amber-300 ${isTarget ? "animate-pulse" : ""}`}
          >
            {/* Tile Artwork or Law Emoji Override */}
            {tile.icon ? (
              <span className="text-lg sm:text-2xl leading-none pointer-events-none">{tile.icon}</span>
            ) : (
              <img
                src={getTileImageUrl(tile)}
                alt={tile.title}
                className={`object-contain pointer-events-none ${isCorner ? "w-[92%] h-[92%]" : "w-[86%] h-[86%]"} ${tile.pawnRounds > 0 ? "opacity-35 grayscale" : ""}`}
              />
            )}

            {/* Outer Price Band */}
            {priceLabel !== null && (
              <span
                className="tile-price-band"
                style={{
                  backgroundColor: groupPalette?.bg ?? "#334155",
                  color: groupPalette?.text ?? "#ffffff",
                }}
              >
                {priceLabel}
              </span>
            )}

            {/* Branches / Hotel Pips */}
            {tile.stars > 0 && (
              <span className="absolute inset-x-0.5 bottom-0.5 flex items-center justify-center gap-0.5 z-10 pointer-events-none">
                {tile.stars >= state.rules.maxStars ? (
                  <span
                    title={`Крупный филиал (${tile.stars})`}
                    className="w-3.5 h-3.5 sm:w-5 sm:h-5 rounded-full bg-gradient-to-br from-amber-400 to-red-600 text-amber-50 border border-amber-200 text-[8px] sm:text-xs font-black grid place-items-center shadow"
                  >
                    ★
                  </span>
                ) : (
                  Array.from({ length: tile.stars }, (_, i) => (
                    <span
                      key={i}
                      className="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-sm bg-gradient-to-b from-emerald-300 to-emerald-600 border border-emerald-950/60 shadow"
                    />
                  ))
                )}
              </span>
            )}

            {/* Custom Law Badge */}
            {tile.badge && (
              <span className="absolute top-0.5 inset-x-0.5 flex justify-center z-10 pointer-events-none">
                <span className="px-1 py-0.2 rounded-full bg-violet-950/90 border border-violet-300/70 text-violet-100 text-[7px] sm:text-[10px] font-extrabold leading-tight truncate max-w-full shadow">
                  {tile.badge}
                </span>
              </span>
            )}

            {/* Mortgage Badge */}
            {tile.pawnRounds > 0 && (
              <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-10 px-1 py-0.5 rounded-full bg-slate-900/95 border border-teal-300/60 text-teal-50 text-[7px] sm:text-[10px] font-bold whitespace-nowrap pointer-events-none shadow">
                🔒 {tile.pawnRounds}
              </span>
            )}

            {/* Inspection Badge */}
            {tile.inspectedRounds > 0 && (
              <span className="absolute top-0.5 left-1/2 -translate-x-1/2 z-10 px-1 py-0.5 rounded-full bg-amber-950/95 border border-amber-400 text-amber-100 text-[7px] sm:text-[10px] font-bold whitespace-nowrap pointer-events-none shadow">
                ⛔ {tile.inspectedRounds}
              </span>
            )}
          </button>
        );
      }),
    [
      state.board,
      state.rules.maxStars,
      highlightedGroup,
      targetableTiles,
      tradeGiveSet,
      tradeTakeSet,
      tradeSelectableSet,
      flashingTiles,
      dimForTrade,
      onTileClick,
    ],
  );
  return (
    <div className="board-frame">
      <div ref={boardRef} className={`game-board select-none ${shaking ? "animate-board-shake" : ""}`}>
        {/* Center stage */}
        <div className="board-center" data-phase={state.phase}>
          <DiceStage state={state} skin={skin} start={start} showSingle={showSingle} who={who} />
          {children}
        </div>

        {/* All 40 Dynamic Board Tiles rendered 100% from state.board */}
        {tiles}

        {state.laws.some((l) => l.spec) && <BoardEffectsLayer state={state} animate={animate} coords={pawnCoords} />}
        {/* Animated Pawns Layer */}
        <div className="pointer-events-none absolute inset-0 z-20">
          {livingPlayers.map((p) => {
            const coord = pawnCoords.get(p.id);
            if (!coord) return null;
            return (
              <span
                key={p.id}
                title={p.displayName}
                style={{
                  left: coord.x,
                  top: coord.y,
                  color: PLAYER_COLORS[p.color] ?? "#fff",
                }}
                data-turn={state.started && state.turn === p.color}
                className={`board-pawn ${!animate ? "board-pawn--instant" : ""}`}
              />
            );
          })}
        </div>

        {/* Dedicated Board-Level Law Widget Layer */}
        <div className="law-board-layer absolute inset-0 z-30 pointer-events-none [&>*]:pointer-events-auto">
          {boardOverlay}
        </div>
      </div>
    </div>
  );
}
