import React, { useEffect, useState } from "react";
import { ArrowLeftRight, ChevronDown, Users, Clock, CreditCard, Scale, Skull, Sparkles, Zap } from "lucide-react";
import {
  ALLOWED_TIMEOUTS,
  DEFAULT_AVATAR_URL,
  PLAYER_COLORS,
  countPlayerCards,
  fmtMoney,
  type GameAction,
  type PublicGameState,
  type PlayerState,
} from "@govnopoly/shared";

interface PlayersSidebarProps {
  state: PublicGameState;
  me: PlayerState | null;
  clockOffsetSec: number;
  cashDeltas: Array<{ id: string; color: number; delta: number }>;
  onAction: (action: GameAction) => Promise<void>;
  onOpenDeck: () => void;
  onOpenLoan: () => void;
  onOpenLaws: () => void;
  onOpenTrade: (targetColor: number) => void;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m ? `${m}:${String(s).padStart(2, "0")}` : `${s}с`;
}

export function PlayersSidebar({
  state,
  me,
  clockOffsetSec,
  cashDeltas,
  onAction,
  onOpenDeck,
  onOpenLoan,
  onOpenLaws,
  onOpenTrade,
}: PlayersSidebarProps) {
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const [openMenuColor, setOpenMenuColor] = useState<number | null>(null);

  useEffect(() => {
    if (!state.started || state.phase === "finished" || !state.turnDeadline) {
      setRemainingSec(null);
      return;
    }
    const tick = () => {
      const now = Date.now() / 1000 + clockOffsetSec;
      setRemainingSec(Math.max(0, Math.ceil(state.turnDeadline! - now)));
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [state.started, state.phase, state.turnDeadline, clockOffsetSec]);

  useEffect(() => {
    if (state.phase === "finished") setOpenMenuColor(null);
  }, [state.phase]);

  const current = state.players.find((p) => p.color === state.turn) ?? null;
  const isCreator = Boolean(me && state.creatorId === me.id && state.phase !== "finished");
  const canAct = Boolean(
    me && !me.lost && current?.id === me.id && state.started && !["finished", "auction", "order"].includes(state.phase),
  );
  const canTrade = canAct && state.phase === "roll" && !state.trade && state.countDeals < state.rules.maxTradesPerTurn;

  let turnHeadline = `Ожидаем игроков · ${state.players.length} / ${state.capacity}`;
  if (state.winner) turnHeadline = `🏆 Победитель · ${state.winner}`;
  else if (state.pending?.kind === "law_implementing") turnHeadline = "🤖 ИИ пишет и тестирует закон…";
  else if (state.started && state.phase === "order")
    turnHeadline = `Жребий · ${current?.id === me?.id ? "ваш бросок" : current?.displayName || ""}`;
  else if (state.started)
    turnHeadline = `Круг ${state.round} · ${current?.id === me?.id ? "ваш ход" : current?.displayName || ""}`;

  const shownPlayers = state.finalPlayers ?? state.players;

  return (
    <aside className="players-rail">
      {/* Turn Status & Creator Controls */}
      <div className="turn-status">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-slate-100 leading-snug">{turnHeadline}</p>
          {remainingSec !== null && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-extrabold tabular-nums border shrink-0 ${
                remainingSec <= 10
                  ? "border-rose-400/70 bg-rose-950/90 text-rose-200 animate-pulse"
                  : "border-amber-400/50 bg-amber-500/15 text-amber-200"
              }`}
            >
              <Clock className="w-3 h-3" />
              {formatTimer(remainingSec)}
            </span>
          )}
        </div>

        {isCreator && (
          <div className="mt-2.5 pt-2.5 border-t border-slate-800 flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <select
              aria-label="Таймер хода"
              value={state.turnTimeout}
              onChange={(e) => void onAction({ action: "set_timer", timeout: Number(e.target.value) })}
              className="flex-1 min-w-[7rem] rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-200"
            >
              {ALLOWED_TIMEOUTS.map((sec) => (
                <option key={sec} value={sec}>
                  {sec === 0 ? "Без таймера" : `${sec} сек`}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300 select-none">
              <input
                type="checkbox"
                aria-label="Быстрый режим"
                checked={state.fastMode}
                onChange={(e) => void onAction({ action: "set_fast_mode", enabled: e.target.checked })}
                className="accent-emerald-400 rounded"
              />
              <Zap className="w-3.5 h-3.5 text-amber-300" />
              <span>Быстро</span>
            </label>
          </div>
        )}
      </div>

      {/* Players List */}
      <div className="players-heading">
        <Users size={17} /> Игроки{" "}
        <span>
          {shownPlayers.length} / {state.capacity}
        </span>
      </div>
      <ul className="players-list">
        {shownPlayers.map((player) => {
          const isCurrent = state.started && state.phase !== "finished" && player.color === state.turn;
          const isMe = player.id === me?.id;
          const pawnHex = PLAYER_COLORS[player.color] ?? "#fff";
          const totalCards = countPlayerCards(player);

          const statusParts: string[] = [];
          if (player.lost) statusParts.push("Банкрот");
          else if (player.inPrison) statusParts.push("В тюрьме");
          else if (isCurrent) statusParts.push(state.phase === "order" ? "Жребий" : "Ходит");
          if (!player.lost && player.frozen) statusParts.push("ФССП");
          if (!player.lost && player.loan) statusParts.push(`Долг ${fmtMoney(player.loan.debt)}`);
          if (!player.lost && totalCards > 0) statusParts.push(`🃏${totalCards}`);

          const deltas = cashDeltas.filter((d) => d.color === player.color);
          const hasMenu =
            (isMe && state.started && !player.lost && state.phase !== "finished") || (!isMe && canTrade && !player.lost);

          const toggleMenu = () => setOpenMenuColor((c) => (c === player.color ? null : player.color));
          return (
            <li
              key={player.id}
              style={
                {
                  borderLeftColor: pawnHex,
                  "--pawn-color": pawnHex,
                  backgroundColor: player.tint || undefined,
                } as React.CSSProperties
              }
              className={`player-card ${isCurrent ? "player-card--current" : ""} ${
                hasMenu ? "cursor-pointer hover:bg-slate-800/90" : ""
              } ${player.lost ? "opacity-55" : ""}`}
            >
              {/* Floating cash deltas */}
              {deltas.map((d) => (
                <span
                  key={d.id}
                  className={`animate-float-delta pointer-events-none absolute -top-2 right-2 z-20 px-1.5 py-0.5 rounded-full text-xs font-extrabold shadow ${
                    d.delta >= 0 ? "bg-emerald-500 text-slate-950" : "bg-rose-500 text-white"
                  }`}
                >
                  {d.delta >= 0 ? `+${fmtMoney(d.delta)}` : fmtMoney(d.delta)} ₽
                </span>
              ))}

              <div
                className="player-main flex items-center gap-2.5 min-w-0"
                role={hasMenu ? "button" : undefined}
                aria-expanded={hasMenu ? openMenuColor === player.color : undefined}
                tabIndex={hasMenu ? 0 : undefined}
                onClick={hasMenu ? toggleMenu : undefined}
                onKeyDown={(e) => {
                  if (hasMenu && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) toggleMenu();
                  }
                }}
              >
                {player.avatar && player.avatar !== DEFAULT_AVATAR_URL ? (
                  <img
                    src={player.avatar}
                    alt=""
                    style={{ borderColor: pawnHex }}
                    className="w-9 h-9 rounded-full object-cover border-2 bg-slate-800 shrink-0"
                  />
                ) : (
                  <span className="player-monogram">{Array.from(player.displayName)[0]?.toUpperCase()}</span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="player-pawn-dot" style={{ backgroundColor: pawnHex }} />
                    <span className="text-xs sm:text-sm font-bold text-slate-100 truncate">
                      {player.displayName}
                      {isMe ? " · вы" : ""}
                    </span>
                    {hasMenu && <ChevronDown aria-hidden="true" size={14} className="ml-auto shrink-0 text-slate-400" />}
                    {player.badge && (
                      <span className="px-1.5 py-0.2 rounded-full bg-violet-500/25 border border-violet-400/50 text-[10px] text-violet-200 font-bold shrink-0">
                        {player.badge}
                      </span>
                    )}
                  </div>
                  {statusParts.length > 0 && (
                    <div className="text-[11px] font-medium text-emerald-300/90 truncate">{statusParts.join(" · ")}</div>
                  )}
                  <div className="mt-0.5 flex items-baseline justify-between gap-2">
                    <span className="player-cash text-sm font-extrabold text-white tabular-nums">
                      {fmtMoney(player.cash)} ₽
                    </span>
                    <span className="text-[10px] text-slate-400 tabular-nums hidden sm:inline">
                      Активы {fmtMoney(player.assets)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Action Dropdown */}
              {openMenuColor === player.color && hasMenu && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mt-2 pt-2 border-t border-slate-700/70 row row--tight"
                >
                  {isMe ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenuColor(null);
                          onOpenDeck();
                        }}
                        className="btn-chip"
                      >
                        <Sparkles className="w-3 h-3 text-emerald-300" /> Колода
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenuColor(null);
                          onOpenLoan();
                        }}
                        className="btn-chip"
                      >
                        <CreditCard className="w-3 h-3 text-sky-300" /> Кредит
                      </button>
                      {state.aiLawsEnabled && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuColor(null);
                            onOpenLaws();
                          }}
                          className="btn-chip btn-chip--violet"
                        >
                          <Scale className="w-3 h-3" /> Законы
                        </button>
                      )}
                      {canAct && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuColor(null);
                            const toCreditor = state.phase === "resolve" && state.pending?.kind === "rent";
                            const msg = toCreditor
                              ? "Объявить банкротство? Все активы и деньги перейдут кредитору."
                              : "Объявить банкротство? Компании вернутся в банк.";
                            if (window.confirm(msg)) void onAction({ action: "bankrupt" });
                          }}
                          className="btn btn--danger-soft btn--sm"
                        >
                          <Skull className="w-3 h-3" /> Банкротство
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenuColor(null);
                        onOpenTrade(player.color);
                      }}
                      className="btn btn--emerald-soft btn--sm"
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5" /> Предложить сделку
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
