import { useEffect, useState } from "react";

export interface CountdownProps {
  targetMs: number;
  nowMs?: number;
  totalSec?: number;
  label?: string;
  accent?: "violet" | "emerald" | "amber" | "rose" | "sky";
}

const BAR_COLORS: Record<string, string> = {
  violet: "bg-violet-400",
  emerald: "bg-emerald-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  sky: "bg-sky-400",
};

export function Countdown({ targetMs, nowMs, totalSec = 10, label, accent = "amber" }: CountdownProps) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    setElapsed(0);
    const started = Date.now();
    const id = window.setInterval(() => setElapsed(Date.now() - started), 200);
    return () => clearInterval(id);
  }, [targetMs, nowMs]);

  const currentNow = nowMs === undefined ? Date.now() : nowMs + elapsed;
  const leftSec = Math.max(0, (targetMs - currentNow) / 1000);
  const pct = Math.max(0, Math.min(100, (leftSec / Math.max(1, totalSec)) * 100));

  return (
    <div className="w-full space-y-1">
      <div className="flex items-center justify-between text-[11px] text-slate-200">
        <span>{label || "Таймер"}</span>
        <span className="font-mono font-bold tabular-nums">{leftSec.toFixed(1)}s</span>
      </div>
      <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
        <div
          className={`h-full transition-all duration-200 ${BAR_COLORS[accent] ?? BAR_COLORS.amber}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
