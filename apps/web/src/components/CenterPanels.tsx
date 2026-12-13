import React, { useEffect, useState } from "react";
import { BookOpen, X } from "lucide-react";
import { INVENTORY_CARDS_META, fmtMoney, type GameAction, type PublicGameState, type InventoryCardKey, type PlayerState } from "@govnopoly/shared";
import { api } from "../lib/api";
import { PropertyPanel } from "./PropertyPanel";
import { LawsPanel } from "./LawsPanel";
import { TradePanel } from "./TradePanel";
import { TradeReviewPanel } from "./TradeReviewPanel";

export type CenterPanelKind =
  | null
  | { kind: "property"; pos: number }
  | { kind: "deck" }
  | { kind: "card-guide" }
  | { kind: "loan" }
  | { kind: "laws" }
  | { kind: "trade"; targetColor: number }
  | { kind: "trade-review" };

export interface TradeDraftState {
  targetColor: number;
  giveCash: number;
  takeCash: number;
  giveCells: number[];
  takeCells: number[];
  giveJailCards: number;
  takeJailCards: number;
  giveCards: Partial<Record<InventoryCardKey, number>>;
  takeCards: Partial<Record<InventoryCardKey, number>>;
}

export interface CenterPanelsProps {
  panel: CenterPanelKind;
  state: PublicGameState;
  me: PlayerState | null;
  busy: boolean;
  tradeDraft: TradeDraftState | null;
  onUpdateTradeDraft: React.Dispatch<React.SetStateAction<TradeDraftState | null>>;
  onClose: () => void;
  onOpenPanel: (panel: CenterPanelKind) => void;
  onAction: (action: GameAction) => Promise<void>;
  onProposeLaw: (draftId: string) => Promise<boolean>;
  onFixLaw: (lawId: string, feedback: string) => Promise<boolean>;
  onEnterCardTargetMode: (mode: "use_subsidy" | "use_cheap_unpawn" | "use_inspection") => void;
}

export function CenterPanels({
  panel,
  state,
  me,
  busy,
  tradeDraft,
  onUpdateTradeDraft,
  onClose,
  onOpenPanel,
  onAction,
  onProposeLaw,
  onFixLaw,
  onEnterCardTargetMode,
}: CenterPanelsProps) {
  const [cardGuide, setCardGuide] = useState<
    Array<{ key: string; title: string; cards: Array<{ title: string; description: string; inventoryKey: string | null }> }>
  >([]);

  useEffect(() => {
    if (panel?.kind === "card-guide" && cardGuide.length === 0) {
      void api.getCardGuide().then((res) => setCardGuide(res.decks)).catch(() => {});
    }
  }, [panel, cardGuide.length]);

  if (!panel) return null;
  if (panel.kind === "laws") return me && (
    <LawsPanel state={state} me={me} busy={busy} onClose={onClose} onAction={onAction} onProposeLaw={onProposeLaw} onFixLaw={onFixLaw} />
  );

  const myTurn = Boolean(
    me && !me.lost && me.color === state.turn && state.started && !["auction", "finished", "order"].includes(state.phase),
  );

  let title = "";
  if (panel.kind === "property") title = state.board[panel.pos]?.title ?? "Клетка";
  else if (panel.kind === "deck") title = "Ваши карты";
  else if (panel.kind === "card-guide") title = "Все карты";
  else if (panel.kind === "loan") title = "Кредит в банке";
  else if (panel.kind === "trade") title = "Предложить сделку";
  else if (panel.kind === "trade-review") title = "Условия сделки";

  return (
    <section className="panel-sheet">
      <div className="panel-header">
        <h2 className="text-sm sm:text-base font-bold text-slate-100 truncate">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Закрыть" className="btn btn--icon">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="panel-body">
        {/* PROPERTY PANEL */}
        {panel.kind === "property" && (
          <PropertyPanel panel={panel} state={state} me={me} busy={busy} onAction={onAction} myTurn={myTurn} />
        )}

        {/* DECK PANEL */}
        {panel.kind === "deck" && me && (() => {
          const owned = INVENTORY_CARDS_META.map((spec) => ({
            ...spec,
            count: spec.source === "player" ? me.jailCards : (me.cards[spec.key] ?? 0),
          })).filter((c) => c.count > 0);

          return (
            <>
              <button
                type="button"
                onClick={() => onOpenPanel({ kind: "card-guide" })}
                className="btn btn--secondary btn--sm self-start"
              >
                <BookOpen className="w-3.5 h-3.5" /> Справочник всех карт
              </button>
              {owned.length === 0 ? (
                <p className="text-slate-400 text-xs">
                  У вас пока нет активных карт. Они выпадают на клетках «Госуслуги» и «Срочные новости».
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {owned.map((card) => {
                    const canUseJail = card.key === "jail_cards" && myTurn && state.phase === "roll" && me.inPrison;
                    const canUseRent = card.key === "rent_immunity" && myTurn && state.phase === "resolve" && state.pending?.kind === "rent";
                    const canTarget =
                      myTurn && (card.key === "subsidy_branch" || card.key === "cheap_unpawn" || card.key === "inspection");
                    const usable = canUseJail || canUseRent || canTarget;
                    return (
                      <article
                        key={card.key}
                        style={{ borderLeftColor: card.accent }}
                        className="card--sub border-l-4 stack stack--tight"
                      >
                        <div className="row row--tight">
                          <span>{card.icon}</span>
                          <strong className="text-xs text-slate-100">{card.title}</strong>
                          <span className="ml-auto badge badge--slate">×{card.count}</span>
                        </div>
                        <p className="text-[11px] text-slate-400 flex-1">{card.desc}</p>
                        {usable ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              if (card.key === "jail_cards") {
                                await onAction({ action: "use_jail_card" });
                                onClose();
                              } else if (card.key === "rent_immunity") {
                                await onAction({ action: "use_rent_immunity" });
                                onClose();
                              } else if (card.key === "subsidy_branch") {
                                onEnterCardTargetMode("use_subsidy");
                              } else if (card.key === "cheap_unpawn") {
                                onEnterCardTargetMode("use_cheap_unpawn");
                              } else if (card.key === "inspection") {
                                onEnterCardTargetMode("use_inspection");
                              }
                            }}
                            className="btn btn--primary btn--sm"
                          >
                            Применить
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-500">
                            {myTurn ? "Сейчас нет цели" : "Доступно в ваш ход"}
                          </span>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          );
        })()}

        {/* CARD GUIDE PANEL */}
        {panel.kind === "card-guide" && (
          <>
            <button
              type="button"
              onClick={() => onOpenPanel({ kind: "deck" })}
              className="btn btn--secondary btn--sm self-start"
            >
              ← К вашим картам
            </button>
            {cardGuide.map((deck) => (
              <section key={deck.key} className="space-y-1">
                <h3 className="font-bold text-emerald-300 text-xs uppercase tracking-wider">
                  {deck.title} · {deck.cards.length}
                </h3>
                <div className="divide-y divide-slate-800">
                  {deck.cards.map((c) => (
                    <div key={c.title} className="py-1.5">
                      <div className="font-semibold text-slate-100 text-xs">{c.title}</div>
                      <div className="text-[11px] text-slate-400">{c.description}</div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </>
        )}

        {/* LOAN PANEL (driven 100% by state.rules & state.loanOptions) */}
        {panel.kind === "loan" && me && (
          me.loan ? (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-slate-400">Сумма кредита</dt>
                  <dd className="font-bold text-white">{fmtMoney(me.loan.principal)} ₽</dd>
                </div>
                <div>
                  <dt className="text-slate-400">К возврату</dt>
                  <dd className="font-bold text-amber-300">{fmtMoney(me.loan.debt)} ₽</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Осталось кругов</dt>
                  <dd className="font-bold text-slate-100">
                    {me.loan.rounds > 0 ? me.loan.rounds : "Срок истёк!"}
                  </dd>
                </div>
              </dl>
              <button
                type="button"
                disabled={busy || !myTurn || (!state.rules.allowNegativeCash && me.cash < me.loan.debt)}
                onClick={async () => {
                  await onAction({ action: "repay_loan" });
                  onClose();
                }}
                className="btn btn--primary btn--full"
              >
                Погасить {fmtMoney(me.loan.debt)} ₽
              </button>
              {!myTurn && <p className="text-xs text-slate-400">Погасить кредит можно в свой ход.</p>}
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs text-slate-400">
                Срок возврата — {state.rules.loanRounds} кр., ставка {state.rules.loanInterestPercent}%. Доступен один активный кредит.
              </p>
              <div className="grid grid-cols-2 gap-2">
                {state.loanOptions.map((opt) => (
                  <button
                    key={opt.amount}
                    type="button"
                    disabled={busy || !myTurn}
                    onClick={async () => {
                      await onAction({ action: "take_loan", amount: opt.amount });
                      onClose();
                    }}
                    className="card--sub hover:border-emerald-400/60 hover:bg-slate-800 stack stack--center gap-0.5 cursor-pointer disabled:opacity-40"
                  >
                    <strong className="text-emerald-300 text-sm">+{fmtMoney(opt.amount)} ₽</strong>
                    <small className="text-[11px] text-slate-400">Вернуть {fmtMoney(opt.debt)} ₽</small>
                  </button>
                ))}
              </div>
              {!myTurn && <p className="text-xs text-slate-400">Взять кредит можно в свой ход.</p>}
            </div>
          )
        )}

        {/* TRADE BUILDER PANEL */}
        {panel.kind === "trade" && me && tradeDraft && (
          <TradePanel state={state} me={me} busy={busy} tradeDraft={tradeDraft} onUpdateTradeDraft={onUpdateTradeDraft} onClose={onClose} onAction={onAction} />
        )}

        {/* TRADE REVIEW PANEL */}
        {panel.kind === "trade-review" && state.trade && me && (
          <TradeReviewPanel state={state} me={me} busy={busy} onClose={onClose} onAction={onAction} />
        )}
      </div>
    </section>
  );
}
