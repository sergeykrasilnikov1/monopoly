import type { CenterPanelsProps } from "./CenterPanels";
import { Send } from "lucide-react";
import { DEFAULT_AVATAR_URL, INVENTORY_CARDS_META, INVENTORY_KEYS, PLAYER_COLORS, fmtMoney, type PlayerState } from "@govnopoly/shared";

interface Props {
  state: CenterPanelsProps["state"];
  me: NonNullable<CenterPanelsProps["me"]>;
  busy: CenterPanelsProps["busy"];
  tradeDraft: NonNullable<CenterPanelsProps["tradeDraft"]>;
  onUpdateTradeDraft: CenterPanelsProps["onUpdateTradeDraft"];
  onClose: CenterPanelsProps["onClose"];
  onAction: CenterPanelsProps["onAction"];
}

export function TradePanel({ state, me, busy, tradeDraft, onUpdateTradeDraft, onClose, onAction }: Props) {
  const recipient = state.players.find((p) => p.color === tradeDraft.targetColor);
  if (!recipient) return null;

  const renderSide = (side: "give" | "take", pl: PlayerState, caption: string) => {
    const cash = side === "give" ? tradeDraft.giveCash : tradeDraft.takeCash;
    const cells = side === "give" ? tradeDraft.giveCells : tradeDraft.takeCells;
    const jailCards = side === "give" ? tradeDraft.giveJailCards : tradeDraft.takeJailCards;
    const cards = side === "give" ? tradeDraft.giveCards : tradeDraft.takeCards;
    const totalVal = cash + cells.reduce((s, pos) => s + (state.board[pos]?.purchasePrice ?? 0), 0);

    return (
      <div className="card--sub space-y-2">
        <div className="flex items-center gap-2">
          <img
            src={pl.avatar || DEFAULT_AVATAR_URL}
            alt=""
            style={{ borderColor: PLAYER_COLORS[pl.color] }}
            className="w-6 h-6 rounded-full border-2 object-cover"
          />
          <div className="min-w-0">
            <div className="text-[10px] text-slate-400">{caption}</div>
            <div className="text-xs font-bold text-slate-100 truncate">{pl.displayName}</div>
          </div>
        </div>
        <label className="flex items-center gap-1.5 text-xs">
          <span className="text-slate-400">₽</span>
          <input
            type="number"
            min={0}
            max={Math.max(0, pl.cash)}
            value={cash}
            onChange={(e) => {
              const val = Math.max(0, Math.min(pl.cash, Math.trunc(Number(e.target.value) || 0)));
              onUpdateTradeDraft((prev) =>
                prev ? { ...prev, [side === "give" ? "giveCash" : "takeCash"]: val } : prev,
              );
            }}
            className="input input--sm"
          />
        </label>

        {pl.jailCards > 0 && (
          <label className="row row--between text-[11px] text-slate-300">
            <span>🗝 УДО (до {pl.jailCards})</span>
            <input
              type="number"
              min={0}
              max={pl.jailCards}
              value={jailCards}
              onChange={(e) => {
                const val = Math.max(0, Math.min(pl.jailCards, Math.trunc(Number(e.target.value) || 0)));
                onUpdateTradeDraft((prev) =>
                  prev ? { ...prev, [side === "give" ? "giveJailCards" : "takeJailCards"]: val } : prev,
                );
              }}
              className="input input--sm w-12 text-center"
            />
          </label>
        )}

        {INVENTORY_KEYS.map((key) => {
          const maxQty = pl.cards[key] ?? 0;
          if (maxQty <= 0) return null;
          const meta = INVENTORY_CARDS_META.find((m) => m.key === key)!;
          return (
            <label key={key} className="row row--between text-[11px] text-slate-300">
              <span>{meta.shortLabel}</span>
              <input
                type="number"
                min={0}
                max={maxQty}
                value={cards[key] ?? 0}
                onChange={(e) => {
                  const val = Math.max(0, Math.min(maxQty, Math.trunc(Number(e.target.value) || 0)));
                  onUpdateTradeDraft((prev) => {
                    if (!prev) return prev;
                    const field = side === "give" ? "giveCards" : "takeCards";
                    return { ...prev, [field]: { ...prev[field], [key]: val } };
                  });
                }}
                className="input input--sm w-12 text-center"
              />
            </label>
          );
        })}

        <div className="space-y-1">
          {cells.length === 0 ? (
            <p className="text-[11px] text-slate-500">Нажимайте на клетки поля</p>
          ) : (
            cells.map((pos) => {
              const tile = state.board[pos];
              return (
                <div key={pos} className="row row--between rounded-lg bg-slate-800 px-2 py-1 text-[11px]">
                  <span className="truncate">{tile.title}</span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateTradeDraft((prev) => {
                        if (!prev) return prev;
                        const field = side === "give" ? "giveCells" : "takeCells";
                        return { ...prev, [field]: prev[field].filter((x) => x !== pos) };
                      })
                    }
                    className="text-slate-400 hover:text-white cursor-pointer px-1"
                  >
                    ×
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="text-xs font-bold text-emerald-300">Всего {fmtMoney(totalVal)} ₽</div>
      </div>
    );
  };

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        await onAction({
          action: "deal",
          target: tradeDraft.targetColor,
          giveCash: tradeDraft.giveCash,
          giveCells: tradeDraft.giveCells,
          giveJailCards: tradeDraft.giveJailCards,
          giveCards: tradeDraft.giveCards,
          takeCash: tradeDraft.takeCash,
          takeCells: tradeDraft.takeCells,
          takeJailCards: tradeDraft.takeJailCards,
          takeCards: tradeDraft.takeCards,
        });
        onClose();
      }}
      className="space-y-2.5"
    >
      <p className="text-[11px] text-slate-400">
        Нажимайте прямо на подсвеченные клетки поля, чтобы добавить их в сделку.
      </p>
      <div className="grid grid-cols-2 gap-2">
        {renderSide("give", me, "Вы отдаёте")}
        {renderSide("take", recipient, "Вы получаете")}
      </div>
      <button type="submit" disabled={busy} className="btn btn--primary btn--full">
        <Send className="w-3.5 h-3.5" /> Отправить предложение
      </button>
    </form>
  );
}
