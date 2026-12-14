import React from "react";

export interface PopupWindowProps {
  x?: number;
  y?: number;
  title: string;
  subtitle?: string;
  accent?: "violet" | "emerald" | "amber" | "rose" | "sky";
  onClick?: () => void;
  onClose?: () => void;
  children?: React.ReactNode;
}

const BORDERS: Record<string, string> = {
  violet: "border-violet-400/70 bg-violet-950/95",
  emerald: "border-emerald-400/70 bg-emerald-950/95",
  amber: "border-amber-400/70 bg-amber-950/95",
  rose: "border-rose-400/70 bg-rose-950/95",
  sky: "border-sky-400/70 bg-sky-950/95",
};

export function PopupWindow({
  x = 50,
  y = 50,
  title,
  subtitle,
  accent = "amber",
  onClick,
  onClose,
  children,
}: PopupWindowProps) {
  const cx = Math.max(12, Math.min(88, x));
  const cy = Math.max(12, Math.min(88, y));

  return (
    <div
      style={{ left: `${cx}%`, top: `${cy}%`, transform: "translate(-50%, -50%)" }}
      className={`absolute z-40 pointer-events-auto w-56 max-w-[46%] rounded-xl border-2 shadow-2xl p-2.5 text-left ${BORDERS[accent] ?? BORDERS.amber}`}
    >
      <div className="flex items-start justify-between gap-2">
        <button type="button" onClick={onClick} className="flex-1 text-left cursor-pointer">
          <div className="text-xs font-extrabold text-white leading-tight">{title}</div>
          {subtitle && <div className="text-[11px] text-slate-200/90 mt-0.5 leading-snug">{subtitle}</div>}
        </button>
        {onClose && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label="Закрыть"
            className="w-6 h-6 rounded-md bg-slate-900/80 hover:bg-slate-700 text-white text-sm leading-none flex items-center justify-center shrink-0 cursor-pointer"
          >
            ×
          </button>
        )}
      </div>
      {children && <div className="mt-1.5">{children}</div>}
    </div>
  );
}
