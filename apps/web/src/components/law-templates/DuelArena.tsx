import { fmtMoney, PLAYER_COLORS } from "@govnopoly/shared";

export interface DuelPlayerInfo {
  name: string;
  color?: number;
  choice?: string;
}

export interface DuelArenaProps {
  title?: string;
  left: DuelPlayerInfo;
  right: DuelPlayerInfo;
  stake?: number;
  status?: string;
  actions?: Array<{ label: string; icon?: string; onClick: () => void; disabled?: boolean }>;
}

export function DuelArena({
  title = "Дуэль",
  left,
  right,
  stake,
  status,
  actions,
}: DuelArenaProps) {
  const leftColor = left.color !== undefined ? PLAYER_COLORS[left.color] ?? "#f87171" : "#f87171";
  const rightColor = right.color !== undefined ? PLAYER_COLORS[right.color] ?? "#60a5fa" : "#60a5fa";

  return (
    <div className="w-full rounded-xl bg-gradient-to-br from-amber-950/90 via-slate-950/90 to-rose-950/90 border border-amber-400/50 px-3 py-2 shadow-xl space-y-1.5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-extrabold text-amber-200 uppercase tracking-wider">⚔️ {title}</span>
        {stake !== undefined && (
          <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-200 font-bold tabular-nums">
            {fmtMoney(stake)} ₽
          </span>
        )}
      </div>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-xs">
        <div className="truncate font-bold text-left" style={{ color: leftColor }}>
          {left.name}
          {left.choice && <span className="block text-[10px] text-slate-300 font-normal">{left.choice}</span>}
        </div>
        <div className="w-7 h-7 rounded-full border border-amber-400/70 bg-amber-500/15 flex items-center justify-center text-[10px] font-black text-amber-300 animate-pulse">
          VS
        </div>
        <div className="truncate font-bold text-right" style={{ color: rightColor }}>
          {right.name}
          {right.choice && <span className="block text-[10px] text-slate-300 font-normal">{right.choice}</span>}
        </div>
      </div>
      {status && <div className="text-[11px] text-slate-200 text-center">{status}</div>}
      {actions && actions.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
          {actions.map((act, i) => (
            <button
              key={i}
              type="button"
              disabled={act.disabled}
              onClick={act.onClick}
              className="px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/50 text-amber-100 cursor-pointer disabled:opacity-45"
            >
              {act.icon ? `${act.icon} ` : ""}
              {act.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
