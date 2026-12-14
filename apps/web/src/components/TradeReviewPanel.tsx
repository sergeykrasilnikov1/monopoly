import type { CenterPanelsProps } from "./CenterPanels";
import { INVENTORY_CARDS_META, fmtMoney, type PlayerState } from "@govnopoly/shared";

interface Props {
  state: CenterPanelsProps["state"];
  me: NonNullable<CenterPanelsProps["me"]>;
  busy: CenterPanelsProps["busy"];
  onClose: CenterPanelsProps["onClose"];
  onAction: CenterPanelsProps["onAction"];
}

export function TradeReviewPanel({ state, me, busy, onClose, onAction }: Props) {
  const offer = state.trade;
  if (!offer) return null;
  const sender = state.players.find((p) => p.color === offer.from);
  const recipient = state.players.find((p) => p.color === offer.to);
  if (!sender || !recipient) return null;

  const renderTerms = (pl: PlayerState, label: string, terms: typeof offer.give) => (
    <div className="card--sub space-y-1.5">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className="font-bold text-xs text-white">{pl.displayName}</div>
      <div className="text-xs text-emerald-300 font-bold">{fmtMoney(terms.cash)} ₽</div>
      {terms.jailCards > 0 && <div className="text-[11px]">🗝 УДО ×{terms.jailCards}</div>}
      {Object.entries(terms.cards).map(([k, q]) =>
        q ? (
          <div key={k} className="text-[11px]">
            {INVENTORY_CARDS_META.find((m) => m.key === k)?.shortLabel ?? k} ×{q}
          </div>
        ) : null,
      )}
      {terms.cells.map((pos) => (
        <div key={pos} className="text-[11px] rounded bg-slate-800 px-2 py-0.5">
          {state.board[pos]?.title}
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {renderTerms(sender, "Предлагает", offer.give)}
        {renderTerms(recipient, "Запрашивает", offer.take)}
      </div>
      <div className="row">
        {sender.id === me.id ? (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              await onAction({ action: "cancel_trade" });
              onClose();
            }}
            className="btn btn--danger flex-1"
          >
            Отменить сделку
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                await onAction({ action: "accept_trade" });
                onClose();
              }}
              className="btn btn--primary flex-1"
            >
              Принять
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                await onAction({ action: "reject_trade" });
                onClose();
              }}
              className="btn btn--secondary flex-1"
            >
              Отклонить
            </button>
          </>
        )}
      </div>
    </div>
  );
}
