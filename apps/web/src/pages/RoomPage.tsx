import { useEffect, useMemo, useRef, useState } from "react";
import { DicePicker, useDiceSkin } from "../dice/Dice";
import { Scale, Send, MessagesSquare } from "lucide-react";
import { PLAYER_COLORS, type BoardTile, type UserSummary } from "@govnopoly/shared";
import { ActionCenter } from "../components/ActionCenter";
import { Board } from "../components/Board";
import { CenterPanels, type CenterPanelKind, type TradeDraftState } from "../components/CenterPanels";
import { LawWidgetsSlot } from "../components/LawWidgets";
import { PlayersSidebar } from "../components/PlayersSidebar";
import { api } from "../lib/api";
import { useRoomConnection } from "../hooks/useRoomConnection";
import { useRoomEffects } from "../hooks/useRoomEffects";

export interface RoomHeaderStatus {
  roomName: string;
  connected: boolean;
  pingMs: number | null;
  reversed: boolean;
}

interface RoomPageProps {
  roomName: string;
  user: UserSummary;
  onHeaderStatus?: (status: RoomHeaderStatus | null) => void;
  onNavigateLobby: () => void;
  onNavigateRoom: (name: string) => void;
}

export function RoomPage({ roomName, user, onHeaderStatus, onNavigateLobby, onNavigateRoom }: RoomPageProps) {
  const {
    shaking,
    flashingTiles,
    cashDeltas,
    toasts,
    eventBanner,
    setEventBanner,
    triggerShake,
    pushToast,
    showEffects,
  } = useRoomEffects(user.id);
  const {
    state,
    connected,
    pingMs,
    animation,
    animate,
    skip,
    busy,
    errorMsg,
    clockOffsetSec,
    sendAction,
    sendLawAction,
    submitLaw,
    handleRematch,
  } = useRoomConnection(roomName, onNavigateLobby, onNavigateRoom, showEffects, user.fullAnimation);
  const [panel, setPanel] = useState<CenterPanelKind>(null);
  const [highlightedGroup, setHighlightedGroup] = useState<number | null>(null);
  const [cardTargetMode, setCardTargetMode] = useState<"use_subsidy" | "use_cheap_unpawn" | "use_inspection" | null>(
    null,
  );
  const [tradeDraft, setTradeDraft] = useState<TradeDraftState | null>(null);
  const [skin, setSkin] = useDiceSkin();
  const [chatText, setChatText] = useState("");
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Sync connection & room status into main app header
  useEffect(() => {
    onHeaderStatus?.({
      roomName: state?.roomName || roomName,
      connected,
      pingMs,
      reversed: state?.rules.moveDirection === -1,
    });
  }, [onHeaderStatus, state?.roomName, state?.rules.moveDirection, roomName, connected, pingMs]);

  useEffect(() => {
    return () => onHeaderStatus?.(null);
  }, [onHeaderStatus]);

  // Auto-scroll chat
  useEffect(() => {
    const feed = chatEndRef.current?.parentElement;
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [state?.log.at(-1)?.id]);

  const me = useMemo(() => state?.players.find((p) => p.id === user.id) ?? null, [state?.players, user.id]);

  const playersByLen = useMemo(
    () => (state ? [...state.players].sort((a, b) => b.displayName.length - a.displayName.length) : []),
    [state?.players],
  );

  // Compute interactive target tiles (flight, inventory cards, AND Server-Driven law_prompt.pickTile!)
  const targetableTiles = useMemo(() => {
    const set = new Set<number>();
    if (!state || !me) return set;

    const myTurn = me.color === state.turn && state.started;
    if (myTurn && state.phase === "resolve" && state.pending?.kind === "flight_choice") {
      for (const t of state.board) if (t.pos !== me.pos) set.add(t.pos);
    }
    if (state.phase === "resolve" && state.pending?.kind === "law_prompt" && state.pending.ui.pickTile) {
      const ui = state.pending.ui;
      const pickTile = ui.pickTile;
      const canRespond = ui.actorColor === null || ui.actorColor === undefined ? myTurn : ui.actorColor === me.color;
      if (canRespond && pickTile) {
        const allowed = pickTile.allowedPos ?? state.board.map((t) => t.pos);
        for (const p of allowed) set.add(p);
      }
    }
    if (cardTargetMode) {
      for (const t of state.board) {
        if (t.kind !== "company") continue;
        if (cardTargetMode === "use_inspection" && t.owner !== null && t.owner !== me.color && t.pawnRounds === 0) {
          set.add(t.pos);
        } else if (
          cardTargetMode === "use_cheap_unpawn" &&
          t.owner === me.color &&
          t.pawnRounds > 0 &&
          (state.rules.allowNegativeCash || me.cash >= t.cheapUnpawnPrice)
        ) {
          set.add(t.pos);
        } else if (
          cardTargetMode === "use_subsidy" &&
          t.owner === me.color &&
          t.companyType &&
          state.rules.allowBuildTypes.includes(t.companyType) &&
          (!state.rules.requireMonopolyToBuild || t.monopoly) &&
          t.stars < state.rules.maxStars
        ) {
          const groupMembers =
            t.group !== null && state.groups[t.group]
              ? state.groups[t.group].map((p) => state.board[p]).filter(Boolean)
              : [t];
          const minStars = Math.min(...groupMembers.map((m) => m.stars));
          if (!groupMembers.some((m) => m.pawnRounds > 0) && (!state.rules.evenBuilding || t.stars === minStars)) {
            set.add(t.pos);
          }
        }
      }
    }
    return set;
  }, [state, me, cardTargetMode]);

  // Trade tile highlights
  const { tradeGiveSet, tradeTakeSet, tradeSelectableSet } = useMemo(() => {
    const give = new Set<number>();
    const take = new Set<number>();
    const sel = new Set<number>();
    if (!state || !me) return { tradeGiveSet: give, tradeTakeSet: take, tradeSelectableSet: sel };

    if (panel?.kind === "trade" && tradeDraft) {
      for (const p of tradeDraft.giveCells) give.add(p);
      for (const p of tradeDraft.takeCells) take.add(p);
      for (const t of state.board) {
        if (t.kind !== "company") continue;
        if (!state.rules.allowTradeBuiltGroups && t.group !== null) {
          const hasStars = state.groups[t.group]?.some((pos) => (state.board[pos]?.stars ?? 0) > 0);
          if (hasStars) continue;
        }
        if (t.owner === me.color || t.owner === tradeDraft.targetColor) sel.add(t.pos);
      }
    } else if (state.trade && (state.trade.from === me.color || state.trade.to === me.color)) {
      for (const p of state.trade.give.cells) give.add(p);
      for (const p of state.trade.take.cells) take.add(p);
    }
    return { tradeGiveSet: give, tradeTakeSet: take, tradeSelectableSet: sel };
  }, [state, me, panel, tradeDraft]);

  const handleTileClick = (tile: BoardTile) => {
    if (!state || !me) return;

    // 1. Trade builder tile toggle
    if (panel?.kind === "trade" && tradeDraft) {
      if (!tradeSelectableSet.has(tile.pos)) return;
      const side = tile.owner === me.color ? "giveCells" : "takeCells";
      setTradeDraft((prev) => {
        if (!prev) return prev;
        const cells = prev[side];
        return {
          ...prev,
          [side]: cells.includes(tile.pos) ? cells.filter((pos) => pos !== tile.pos) : [...cells, tile.pos],
        };
      });
      return;
    }

    // 2. Server-Driven Law Prompt pickTile
    if (
      state.phase === "resolve" &&
      state.pending?.kind === "law_prompt" &&
      state.pending.ui.pickTile &&
      targetableTiles.has(tile.pos)
    ) {
      void sendLawAction(state.pending.ui.lawId, state.pending.ui.pickTile.action, { pos: tile.pos, cell: tile.pos });
      return;
    }

    // 3. Flight choice
    if (
      state.phase === "resolve" &&
      state.pending?.kind === "flight_choice" &&
      me.color === state.turn &&
      tile.pos !== me.pos
    ) {
      void sendAction({ action: "choose_flight", cell: tile.pos });
      return;
    }

    // 4. Card target mode
    if (cardTargetMode) {
      const mode = cardTargetMode;
      setCardTargetMode(null);
      if (targetableTiles.has(tile.pos)) {
        void sendAction({ action: mode, cell: tile.pos });
        return;
      }
    }

    // 5. Inspect property
    setHighlightedGroup(tile.group);
    setPanel({ kind: "property", pos: tile.pos });
  };

  // Hotkeys: Escape closes open center panel / cancels target mode; Space rolls dice on your turn
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        if (cardTargetMode) {
          setCardTargetMode(null);
          return;
        }
        if (panel) {
          setPanel(null);
          setHighlightedGroup(null);
          setTradeDraft(null);
        }
        return;
      }

      if (e.code === "Space" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        const editable = (e.target as HTMLElement | null)?.isContentEditable;
        if (tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || editable) return;
        if (!state || !me || me.lost || !state.started || busy || !connected || panel) return;
        const myTurnNow = state.turn === me.color;
        const canRoll =
          myTurnNow &&
          ((state.phase === "roll" && !state.trade) ||
            (state.phase === "order" && Boolean(state.order?.pending.includes(me.color))));
        if (canRoll) {
          e.preventDefault();
          void sendAction({ action: "roll" });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state, me, busy, connected, panel, cardTargetMode, sendAction]);

  if (!state || !animation) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 p-6">
        {errorMsg ? (
          <div className="rounded-xl bg-rose-950/80 border border-rose-500/50 px-4 py-3 text-sm text-rose-200">
            {errorMsg}
          </div>
        ) : (
          <div className="text-slate-300 text-sm animate-pulse">Подключение к комнате «{roomName}»…</div>
        )}
        <button
          type="button"
          onClick={onNavigateLobby}
          className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
        >
          ← В лобби
        </button>
      </div>
    );
  }

  return (
    <div data-theme={state.rules.boardTheme || "default"} className="game-shell">
      <LawWidgetsSlot
        slot="viewport"
        state={state}
        me={me}
        onLawAction={sendLawAction}
        onShake={triggerShake}
        onToast={pushToast}
        clockOffsetSec={clockOffsetSec}
      />

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-xs">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="rounded-xl border border-violet-400/50 bg-slate-900/95 backdrop-blur-md px-3.5 py-2.5 shadow-2xl"
            >
              <div className="text-xs font-bold text-violet-200">{t.title}</div>
              {t.text && <div className="text-[11px] text-slate-300 mt-0.5">{t.text}</div>}
            </div>
          ))}
        </div>
      )}

      {/* Left Sidebar: Turn + Players */}
      <PlayersSidebar
        state={state}
        me={me}
        clockOffsetSec={clockOffsetSec}
        cashDeltas={cashDeltas}
        onAction={sendAction}
        onOpenDeck={() => setPanel({ kind: "deck" })}
        onOpenLoan={() => setPanel({ kind: "loan" })}
        onOpenLaws={() => setPanel({ kind: "laws" })}
        onOpenTrade={(targetColor) => {
          setTradeDraft({
            targetColor,
            giveCash: 0,
            takeCash: 0,
            giveCells: [],
            takeCells: [],
            giveJailCards: 0,
            takeJailCards: 0,
            giveCards: {},
            takeCards: {},
          });
          setPanel({ kind: "trade", targetColor });
        }}
      />

      <DicePicker skin={skin} onChange={setSkin} />
      <div className="chat-box">
        <h2>
          <MessagesSquare size={17} /> Чат и события
        </h2>
        <div className="chat-messages">
          <div className="mt-auto" />
          {state.log.map((entry) => {
            const baseClass =
              entry.kind === "law" ? "text-violet-200" : entry.kind === "event" ? "text-sky-200" : "text-slate-300";

            if (entry.authorName) {
              const body = entry.text.startsWith(`${entry.authorName}: `)
                ? entry.text.slice(entry.authorName.length + 2)
                : entry.text;
              return (
                <div key={entry.id} className="leading-snug break-words">
                  <span style={{ color: PLAYER_COLORS[entry.authorColor ?? 0] ?? "#fff" }} className="font-bold">
                    {entry.authorName}:{" "}
                  </span>
                  <span className="text-slate-200">{body}</span>
                </div>
              );
            }

            const matched = playersByLen.find(
              (p) =>
                entry.text.startsWith(`${p.displayName} `) ||
                entry.text.startsWith(`${p.displayName}: `) ||
                entry.text.startsWith(`${p.displayName}, `),
            );
            if (matched) {
              const rest = entry.text.slice(matched.displayName.length);
              return (
                <div key={entry.id} className="leading-snug break-words">
                  <span style={{ color: PLAYER_COLORS[matched.color] ?? "#fff" }} className="font-bold">
                    {matched.displayName}
                  </span>
                  <span className={baseClass}>{rest}</span>
                </div>
              );
            }

            return (
              <div key={entry.id} className="leading-snug break-words">
                <span className={baseClass}>{entry.text}</span>
              </div>
            );
          })}
          <div ref={chatEndRef} />
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const msg = chatText.trim();
            if (!msg) return;
            setChatText("");
            await sendAction({ action: "chat", message: msg });
          }}
          className="chat-form"
        >
          <input
            type="text"
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            maxLength={500}
            disabled={!connected}
            placeholder="Сообщение в чат…"
            className="input input--sm flex-1 min-w-0"
          />
          <button
            aria-label="Отправить сообщение"
            type="submit"
            disabled={!connected || !chatText.trim()}
            className="btn btn--icon"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>

      {/* Main Board */}
      <div className="board-slot">
        <Board
          skin={skin}
          state={state}
          me={me}
          highlightedGroup={highlightedGroup}
          targetableTiles={targetableTiles}
          tradeGiveSet={tradeGiveSet}
          tradeTakeSet={tradeTakeSet}
          tradeSelectableSet={tradeSelectableSet}
          flashingTiles={flashingTiles}
          shaking={shaking}
          animation={animation}
          animate={animate}
          onTileClick={handleTileClick}
          boardOverlay={
            <LawWidgetsSlot
              slot="board"
              state={state}
              me={me}
              onLawAction={sendLawAction}
              onShake={triggerShake}
              onToast={pushToast}
              clockOffsetSec={clockOffsetSec}
            />
          }
        >
          {/* Active Modifiers + Laws Chips */}
          {(state.modifiers.length > 0 || state.laws.length > 0) && (
            <div className="table-laws row row--center row--tight shrink-0">
              {state.modifiers.map((m) => (
                <span key={m.id} className="badge badge--amber">
                  {m.title} ({m.rounds} кр.)
                </span>
              ))}
              {state.laws.map((law) => (
                <button
                  key={law.id}
                  type="button"
                  onClick={() => setPanel({ kind: "laws" })}
                  className="badge badge--violet cursor-pointer hover:bg-violet-900/70"
                >
                  <Scale className="w-3 h-3" />
                  {law.title} ({law.rounds} кр.)
                </button>
              ))}
            </div>
          )}

          {/* Dedicated Law Banner Slot (never wiped by engine!) */}
          <div className="table-banner shrink-0 max-h-[28%] overflow-y-auto overflow-x-hidden w-full space-y-1">
            <LawWidgetsSlot
              slot="banner"
              state={state}
              me={me}
              onLawAction={sendLawAction}
              onShake={triggerShake}
              onToast={pushToast}
              clockOffsetSec={clockOffsetSec}
            />
          </div>

          {/* Card Event Banner */}
          {eventBanner && (
            <div
              onClick={() => setEventBanner(null)}
              className={`table-event shrink-0 rounded-xl border px-3 py-1.5 text-left text-xs cursor-pointer shadow-lg ${
                eventBanner.deck === "news"
                  ? "border-amber-400/60 bg-amber-950/90 text-amber-100"
                  : "border-sky-400/60 bg-sky-950/90 text-sky-100"
              }`}
            >
              <div className="text-[10px] opacity-80">
                {eventBanner.deckLabel} · {eventBanner.player}
              </div>
              <div className="font-bold">{eventBanner.title}</div>
              <div className="text-[11px] opacity-90">{eventBanner.text}</div>
            </div>
          )}

          {/* Error Box */}
          {errorMsg && <div className="alert alert--error shrink-0">{errorMsg}</div>}

          {/* Card Target Mode Hint */}
          {cardTargetMode && (
            <div className="alert alert--amber shrink-0 row row--center">
              <span>Выберите подсвеченную компанию на поле</span>
              <button
                type="button"
                onClick={() => setCardTargetMode(null)}
                className="underline font-bold cursor-pointer"
              >
                Отмена
              </button>
            </div>
          )}

          {/* Main Action Controls */}
          <div className="table-actions">
            {animation.busy ? (
              <button type="button" className="btn" onClick={skip}>
                Пропустить анимацию
              </button>
            ) : (
              <ActionCenter
                state={state}
                me={me}
                busy={busy || !connected}
                onAction={sendAction}
                onLawAction={sendLawAction}
                onRematch={handleRematch}
                onOpenPanel={(kind) => setPanel({ kind })}
              />
            )}
          </div>

          {/* Dedicated Center Slot for Rich Law Mini-Game Widgets */}
          <div className="table-widget shrink-0 max-h-[46%] overflow-y-auto overflow-x-hidden w-full">
            <LawWidgetsSlot
              slot="center"
              state={state}
              me={me}
              onLawAction={sendLawAction}
              onShake={triggerShake}
              onToast={pushToast}
              clockOffsetSec={clockOffsetSec}
            />
          </div>

          <CenterPanels
            panel={panel}
            state={state}
            me={me}
            busy={busy || !connected}
            tradeDraft={tradeDraft}
            onUpdateTradeDraft={setTradeDraft}
            onClose={() => {
              setPanel(null);
              setHighlightedGroup(null);
              setTradeDraft(null);
            }}
            onOpenPanel={setPanel}
            onAction={sendAction}
            onProposeLaw={(id) => submitLaw(api.submitLaw(state.roomId, id, state.revision))}
            onFixLaw={(id, feedback) => submitLaw(api.fixActiveLaw(state.roomId, id, feedback))}
            onEnterCardTargetMode={(mode) => {
              setCardTargetMode(mode);
              setPanel(null);
            }}
          />

          {/* Dedicated Full-Center Overlay Slot for Modal Law Mini-Games */}
          <LawWidgetsSlot
            slot="overlay"
            state={state}
            me={me}
            onLawAction={sendLawAction}
            onShake={triggerShake}
            onToast={pushToast}
            clockOffsetSec={clockOffsetSec}
          />
        </Board>
      </div>
    </div>
  );
}
