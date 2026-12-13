import { VoteDemo } from "../laws/MiniGame";
import React, { useEffect, useState } from "react";
import { Bot, Layers, CreditCard, Dices, Gavel, LogOut, RotateCcw, Scale, Sparkles } from "lucide-react";
import { countPlayerCards, fmtMoney, type GameAction, type PublicGameState, type PlayerState } from "@govnopoly/shared";
import { LawIcons } from "./LawUIKit";

function renderPromptIcon(icon?: string, className = "w-4 h-4 shrink-0"): React.ReactNode {
  if (!icon) return null;
  const trimmed = icon.trim();
  const LucideComp = (LawIcons as Record<string, React.ComponentType<{ className?: string }>>)[trimmed];
  if (LucideComp) return <LucideComp className={className} />;
  return <span>{trimmed}</span>;
}

interface ActionCenterProps {
  state: PublicGameState;
  me: PlayerState | null;
  busy: boolean;
  onAction: (action: GameAction) => Promise<void>;
  onLawAction: (lawId: string, name: string, payload?: Record<string, unknown>) => Promise<void>;
  onRematch: () => Promise<void>;
  onOpenPanel: (panel: "deck" | "loan" | "laws" | "trade-review") => void;
}

export function ActionCenter({
  state,
  me,
  busy,
  onAction,
  onLawAction,
  onRematch,
  onOpenPanel,
}: ActionCenterProps) {
  const [casinoPicks, setCasinoPicks] = useState<number[]>([]);

  useEffect(() => {
    if (state.pending?.kind !== "casino") setCasinoPicks([]);
  }, [state.pending?.kind]);

  if (!me) return null;

  const current = state.players.find((p) => p.color === state.turn) ?? null;
  const myTurn = current?.id === me.id;
  const totalCards = countPlayerCards(me);

  const quickBar =
    state.started && !me.lost && state.phase !== "finished" ? (
      <div className="quick-bar">
        <button type="button" onClick={() => onOpenPanel("deck")} className="btn-chip">
          <Layers size={15}/> Колода{totalCards > 0 ? ` · ${totalCards}` : ""}
        </button>
        <button type="button" onClick={() => onOpenPanel("loan")} className="btn-chip">
          <CreditCard size={15}/> Кредит{me.loan ? ` (${me.loan.rounds} кр.)` : ""}
        </button>
        {state.aiLawsEnabled && (
          <button type="button" onClick={() => onOpenPanel("laws")} className="btn-chip btn-chip--violet">
            <Scale className="w-3.5 h-3.5" />
            ИИ-законы{state.laws.length > 0 ? ` · ${state.laws.length}` : ""}
          </button>
        )}
      </div>
    ) : null;

  // Lobby / Lost / Finished
  if (!state.started || me.lost || state.phase === "finished") {
    return (
      <div className="row row--center">
        {!state.started && state.creatorId === me.id && state.players.length < state.capacity && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onAction({ action: "add_bot" })}
            className="btn btn--primary"
          >
            <Bot className="w-4 h-4" /> Добавить бота
          </button>
        )}
        {state.phase === "finished" && (
          <button type="button" disabled={busy} onClick={onRematch} className="btn btn--primary">
            <RotateCcw className="w-4 h-4" /> Реванш
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => onAction({ action: "leave" })} className="btn btn--secondary">
          <LogOut className="w-3.5 h-3.5" /> Покинуть комнату
        </button>
      </div>
    );
  }

  // Order roll-off
  if (state.phase === "order") {
    const rolls = state.order?.rolls ?? {};
    const rolledText = Object.entries(rolls)
      .map(([col, val]) => {
        const pl = state.players.find((p) => p.color === Number(col));
        return `${pl?.displayName ?? ""}: ${val}`;
      })
      .join(", ");
    return (
      <div className="stack stack--center">
        <p className="text-xs sm:text-sm text-slate-300">
          Бросок кубика на право первого хода{rolledText ? ` (${rolledText})` : ""}
        </p>
        {myTurn && (
          <button type="button" disabled={busy} onClick={() => onAction({ action: "roll" })} className="btn btn--primary roll-button">
            <Dices className="w-4 h-4" /> Бросить кубик
          </button>
        )}
      </div>
    );
  }

  const pending = state.pending;

  // Auction
  if (state.phase === "auction" && pending?.kind === "auction") {
    const bidder = state.players.find((p) => p.color === pending.bidder);
    const tile = state.board[pending.cell];
    return (
      <div className="stack stack--center">
        <p className="text-xs sm:text-sm text-amber-200 font-medium">
          Аукцион · «{tile?.title}». Ход ставки: <strong>{bidder?.displayName}</strong>
        </p>
        {bidder?.id === me.id && (
          <div className="row row--center">
            <button
              type="button"
              disabled={busy || me.cash < pending.price}
              onClick={() => onAction({ action: "bid" })}
              className="btn btn--amber"
            >
              Ставка {fmtMoney(pending.price)} ₽
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "pass_bid" })}
              className="btn btn--secondary"
            >
              Пас
            </button>
          </div>
        )}
      </div>
    );
  }

  // Law Implementing (Phase 2 with live self-healing status)
  if (pending?.kind === "law_implementing") {
    return (
      <div className="card card--tight card--violet text-left max-w-md mx-auto w-full">
        <div className="row text-violet-100 font-bold text-sm">
          <Sparkles className="w-4 h-4 text-amber-300 animate-spin" />
          <span>Закон «{pending.plan.title}» одобрен</span>
        </div>
        <p className="text-xs text-slate-300 mt-1">{pending.plan.summary}</p>
        <div className="mt-2 px-3 py-1.5 rounded-lg bg-violet-900/60 border border-violet-400/40 text-xs font-semibold text-violet-100 animate-pulse">
          🤖 {pending.stage || "ИИ пишет и тестирует код закона…"}
        </div>
      </div>
    );
  }

  // Law Vote
  if (pending?.kind === "law_vote") {
    const yes = Object.values(pending.votes).filter((v) => v === "yes").length;
    const no = Object.values(pending.votes).filter((v) => v === "no").length;
    const alreadyVoted = String(me.color) in pending.votes;
    return (
      <div className="card card--tight card--violet text-left max-w-md mx-auto w-full">
        <div className="row row--between">
          <strong className="text-sm text-violet-100 inline-flex items-center gap-1.5">
            <Gavel className="w-4 h-4 text-violet-300" />
            «{pending.plan.title}»
          </strong>
          <span className="badge badge--violet">{pending.plan.rounds} кр.</span>
        </div>
        <p className="text-xs text-slate-200 mt-1">{pending.plan.summary}</p>
        {pending.plan.compatibility && <p className="text-xs text-emerald-300">{pending.plan.compatibility}</p>}
        {pending.plan.spec && <VoteDemo spec={pending.plan.spec} me={me} players={state.players}/> }
        {pending.plan.drawback && (
          <p className="text-xs text-amber-300 mt-1">🐒 Обезьянья лапа: {pending.plan.drawback}</p>
        )}
        <div className="text-[11px] text-slate-400 mt-1.5">
          За {yes} · Против {no} · Ожидаем {state.players.filter(p=>!p.lost && !(p.color in pending.votes)).map(p=>p.displayName).join(", ") || "итоги"}
        </div>
        {!alreadyVoted ? (
          <div className="row mt-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "vote_law", vote: "yes" })}
              className="btn btn--primary btn--sm"
            >
              За
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "vote_law", vote: "no" })}
              className="btn btn--secondary btn--sm"
            >
              Против
            </button>
            {me.vetoTokens > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onAction({ action: "vote_law", vote: "veto" })}
                className="btn btn--danger btn--sm"
              >
                ВЕТО ({me.vetoTokens})
              </button>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-400 mt-2">Вы проголосовали. Ожидаем остальных игроков…</p>
        )}
      </div>
    );
  }

  // Server-Driven Law Prompt UI (any law can invoke ctx.prompt(...) for instant gorgeous UI!)
  if (pending?.kind === "law_prompt") {
    const ui = pending.ui;
    const canRespond = ui.actorColor === null || ui.actorColor === undefined ? myTurn : ui.actorColor === me.color;
    const accentStyles: Record<string, string> = {
      violet: "border-violet-400/50 bg-violet-950/75",
      emerald: "border-emerald-400/50 bg-emerald-950/75",
      amber: "border-amber-400/50 bg-amber-950/75",
      rose: "border-rose-400/50 bg-rose-950/75",
      sky: "border-sky-400/50 bg-sky-950/75",
      gold: "border-amber-300/60 bg-amber-950/80",
    };
    const btnStyles: Record<string, string> = {
      primary: "btn btn--primary btn--sm",
      secondary: "btn btn--secondary btn--sm",
      danger: "btn btn--danger btn--sm",
      gold: "btn btn--amber btn--sm",
    };

    return (
      <div className={`card card--tight max-w-md mx-auto w-full ${accentStyles[ui.accent ?? "violet"] ?? accentStyles.violet}`}>
        <div className="font-bold text-sm text-white row row--center row--tight">
          {renderPromptIcon(ui.icon)}
          <span>{ui.title}</span>
        </div>
        {ui.description && <p className="text-xs text-slate-200 mt-1">{ui.description}</p>}
        {canRespond ? (
          <div className="stack stack--center mt-2.5">
            {ui.buttons && ui.buttons.length > 0 && (
              <div className="row row--center row--tight">
                {ui.buttons.map((b, i) => {
                  const actionName = b.action || (b as unknown as { name?: string }).name || "";
                  return (
                    <button
                      key={i}
                      type="button"
                      disabled={busy || Boolean(b.disabled) || !actionName}
                      onClick={() => onLawAction(ui.lawId, actionName, b.payload ?? {})}
                      className={btnStyles[b.variant ?? "primary"] ?? btnStyles.primary}
                    >
                      {renderPromptIcon(b.icon, "w-3.5 h-3.5 shrink-0")}
                      <span>{b.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {ui.pickTile && (
              <p className="text-xs text-amber-200 font-medium">
                {ui.pickTile.label || "Нажмите на подсвеченную клетку поля."}
              </p>
            )}
            {ui.pickPlayer && (
              <div className="row row--center row--tight">
                {(ui.pickPlayer.allowedColors ?? state.players.filter((p) => !p.lost && p.color !== me.color).map((p) => p.color)).map(
                  (col) => {
                    const target = state.players.find((p) => p.color === col);
                    if (!target) return null;
                    return (
                      <button
                        key={col}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onLawAction(ui.lawId, ui.pickPlayer!.action, { target: col, color: col })
                        }
                        className="btn btn--secondary btn--sm"
                      >
                        {target.displayName}
                      </button>
                    );
                  },
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-400 mt-2">Ожидаем решения игрока…</p>
        )}
        {quickBar}
      </div>
    );
  }

  // Trade banner for sender/receiver
  const tradeBanner =
    state.trade && (state.trade.from === me.color || state.trade.to === me.color) ? (
      <div className="card--sub border-emerald-400/40 row row--center text-xs">
        <span className="text-slate-200">
          Сделка{" "}
          <strong>{state.players.find((p) => p.color === state.trade!.from)?.displayName}</strong> →{" "}
          <strong>{state.players.find((p) => p.color === state.trade!.to)?.displayName}</strong>
        </span>
        <button type="button" onClick={() => onOpenPanel("trade-review")} className="btn btn--secondary btn--sm">
          Условия
        </button>
        {state.trade.from === me.color ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onAction({ action: "cancel_trade" })}
            className="btn btn--danger btn--sm"
          >
            Отменить
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "accept_trade" })}
              className="btn btn--primary btn--sm"
            >
              Принять
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "reject_trade" })}
              className="btn btn--secondary btn--sm"
            >
              Отклонить
            </button>
          </>
        )}
      </div>
    ) : null;

  if (!myTurn) {
    return (
      <div className="stack stack--tight stack--center">
        {tradeBanner}
        {quickBar}
      </div>
    );
  }

  return (
    <div className="stack stack--center">
      {tradeBanner}

      {/* Roll phase */}
      {state.phase === "roll" && !state.trade && (
        <div className="row row--center">
          <button type="button" disabled={busy} onClick={() => onAction({ action: "roll" })} className="btn btn--primary roll-button">
            <Dices className="w-4 h-4" />
            Бросить кубики
          </button>
          {me.inPrison && me.jailCards > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "use_jail_card" })}
              className="btn btn--sky-soft"
            >
              🗝 Использовать УДО
            </button>
          )}
          {me.inPrison && (
            <button
              type="button"
              disabled={busy || (!state.rules.allowNegativeCash && me.cash < state.rules.bailCost)}
              onClick={() => onAction({ action: "bail" })}
              className="btn btn--secondary"
            >
              Выйти за {fmtMoney(state.rules.bailCost)} ₽
            </button>
          )}
        </div>
      )}

      {/* Purchase */}
      {pending?.kind === "purchase" && (
        <div className="stack stack--tight stack--center">
          <p className="text-xs sm:text-sm font-semibold text-slate-100">{state.board[pending.cell]?.title}</p>
          <div className="row row--center">
            <button
              type="button"
              disabled={busy || (!state.rules.allowNegativeCash && me.cash < pending.amount)}
              onClick={() => onAction({ action: "buy_company" })}
              className="btn btn--primary"
            >
              Купить за {fmtMoney(pending.amount)} ₽
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "start_auction" })}
              className="btn btn--secondary"
            >
              Аукцион
            </button>
          </div>
        </div>
      )}

      {/* Dynamic Casino driven 100% by state.rules */}
      {pending?.kind === "casino" && (
        <div className="stack stack--center w-full max-w-sm">
          <p className="text-xs text-amber-200">
            Казино · до {state.rules.casinoMaxPicks} чисел (1–{state.rules.casinoSides}). Взнос{" "}
            <strong>{fmtMoney(state.rules.casinoBet)} ₽</strong>
          </p>
          <div className="row row--center row--tight">
            {Array.from({ length: state.rules.casinoSides }, (_, i) => i + 1).map((num) => {
              const checked = casinoPicks.includes(num);
              return (
                <button
                  key={num}
                  type="button"
                  onClick={() =>
                    setCasinoPicks((prev) =>
                      prev.includes(num)
                        ? prev.filter((x) => x !== num)
                        : prev.length < state.rules.casinoMaxPicks
                          ? [...prev, num]
                          : prev,
                    )
                  }
                  className={`w-8 h-8 rounded-lg border font-bold text-xs cursor-pointer transition ${
                    checked
                      ? "bg-amber-400 text-slate-950 border-amber-200 shadow"
                      : "bg-slate-800/90 text-slate-200 border-slate-600 hover:bg-slate-700"
                  }`}
                >
                  {num}
                </button>
              );
            })}
          </div>
          <div className="row row--center">
            <button
              type="button"
              disabled={
                busy ||
                casinoPicks.length === 0 ||
                (!state.rules.allowNegativeCash && me.cash < state.rules.casinoBet)
              }
              onClick={async () => {
                const picks = [...casinoPicks];
                setCasinoPicks([]);
                await onAction({ action: "casino", picks });
              }}
              className="btn btn--amber btn--sm"
            >
              {casinoPicks.length > 0
                ? `Выплата ${fmtMoney(state.casinoPayouts[String(casinoPicks.length)] ?? Math.floor(state.rules.casinoPool / casinoPicks.length))} ₽`
                : "Сыграть"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCasinoPicks([]);
                void onAction({ action: "casino", picks: [] });
              }}
              className="btn btn--secondary btn--sm"
            >
              Пропустить
            </button>
          </div>
        </div>
      )}

      {/* Risk choice */}
      {pending?.kind === "risk_choice" && (
        <div className="stack stack--tight stack--center">
          <p className="text-xs sm:text-sm font-semibold text-amber-200">{pending.eventTitle}</p>
          <div className="row row--center">
            <button
              type="button"
              disabled={busy || (!state.rules.allowNegativeCash && me.cash < pending.safeCost)}
              onClick={() => onAction({ action: "risk_choice", choice: "safe" })}
              className="btn btn--primary btn--sm"
            >
              Заплатить {fmtMoney(pending.safeCost)} ₽
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction({ action: "risk_choice", choice: "risk" })}
              className="btn btn--amber-soft btn--sm"
            >
              Рискнуть (±{fmtMoney(pending.riskAmount)} ₽)
            </button>
          </div>
        </div>
      )}

      {/* Flight choice */}
      {pending?.kind === "flight_choice" && (
        <p className="text-xs sm:text-sm text-amber-200 font-medium">
          ✈️ Авиабилет · нажмите на любую клетку поля для перелёта.
        </p>
      )}

      {/* Swap choice */}
      {pending?.kind === "swap_choice" && (
        <div className="stack stack--tight stack--center">
          <p className="text-xs sm:text-sm text-sky-200 font-medium">Обмен местами · выберите соперника:</p>
          <div className="row row--center row--tight">
            {pending.targets.map((col) => {
              const target = state.players.find((p) => p.color === col);
              if (!target) return null;
              return (
                <button
                  key={col}
                  type="button"
                  disabled={busy}
                  onClick={() => onAction({ action: "choose_swap", target: col })}
                  className="btn btn--sky btn--sm"
                >
                  Поменяться с {target.displayName}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Payment / Settlement */}
      {pending &&
        (pending.kind === "rent" ||
          pending.kind === "tax" ||
          pending.kind === "taxi" ||
          pending.kind === "chance" ||
          pending.kind === "prison_fine" ||
          pending.kind === "loan_repay") && (
          <div className="stack stack--tight stack--center">
            <p className="text-xs sm:text-sm font-semibold text-slate-100">
              {pending.kind === "rent"
                ? `Аренда · «${state.board[pending.cell]?.title}»`
                : pending.kind === "tax"
                  ? "Налог ФНС"
                  : pending.kind === "taxi"
                    ? "Такси"
                    : pending.kind === "prison_fine"
                      ? "Штраф за выход из тюрьмы"
                      : pending.kind === "loan_repay"
                        ? "Погашение банковского кредита"
                        : pending.kind === "chance"
                          ? pending.eventTitle
                          : "Оплата"}
            </p>
            <div className="row row--center">
              <button
                type="button"
                disabled={busy || (pending.amount > 0 && !state.rules.allowNegativeCash && me.cash < pending.amount)}
                onClick={() => onAction({ action: "settle" })}
                className="btn btn--primary"
              >
                {pending.amount < 0 ? "Получить " : "Оплатить "}
                {fmtMoney(Math.abs(pending.amount))} ₽
              </button>
              {pending.kind === "rent" && (me.cards.rent_immunity ?? 0) > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onAction({ action: "use_rent_immunity" })}
                  className="btn btn--emerald-soft btn--sm"
                >
                  🛡 Налоговые каникулы (0 ₽)
                </button>
              )}
            </div>
          </div>
        )}

      {quickBar}
    </div>
  );
}
