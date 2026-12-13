export interface TickerBannerProps {
  title: string;
  text?: string;
  badge?: string;
  accent?: "emerald" | "rose" | "amber" | "violet" | "sky";
  pulse?: boolean;
}

const ACCENTS: Record<string, string> = {
  emerald: "border-emerald-400/50 bg-emerald-950/80 text-emerald-100",
  rose: "border-rose-400/50 bg-rose-950/80 text-rose-100",
  amber: "border-amber-400/50 bg-amber-950/80 text-amber-100",
  violet: "border-violet-400/50 bg-violet-950/80 text-violet-100",
  sky: "border-sky-400/50 bg-sky-950/80 text-sky-100",
};

const DOT_COLORS: Record<string, string> = {
  emerald: "bg-emerald-400",
  rose: "bg-rose-400",
  amber: "bg-amber-400",
  violet: "bg-violet-400",
  sky: "bg-sky-400",
};

export function TickerBanner({ title, text, badge, accent = "emerald", pulse = true }: TickerBannerProps) {
  return (
    <div
      className={`w-full rounded-xl border px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs shadow ${
        ACCENTS[accent] ?? ACCENTS.emerald
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${DOT_COLORS[accent] ?? DOT_COLORS.emerald} ${
            pulse ? "animate-ping" : ""
          }`}
        />
        <span className="font-bold truncate">{title}</span>
        {text && <span className="text-[11px] opacity-85 truncate hidden sm:inline">· {text}</span>}
      </div>
      {badge && (
        <span className="px-1.5 py-0.5 rounded-full bg-black/30 border border-current/30 text-[10px] font-bold shrink-0">
          {badge}
        </span>
      )}
    </div>
  );
}
