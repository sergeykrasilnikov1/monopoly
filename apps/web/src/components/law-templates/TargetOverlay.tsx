export interface TargetOverlayProps {
  effect?: "meteors" | "matrix" | "neon" | "snow" | "alert";
  active?: boolean;
  label?: string;
}

const EFFECT_STYLES: Record<string, { bg: string; emoji: string; count: number }> = {
  meteors: { bg: "from-rose-600/15 via-transparent to-amber-500/10", emoji: "☄️", count: 6 },
  matrix: { bg: "from-emerald-500/12 via-transparent to-emerald-900/10", emoji: "01", count: 8 },
  neon: { bg: "from-cyan-500/12 via-transparent to-fuchsia-500/12", emoji: "✦", count: 6 },
  snow: { bg: "from-sky-300/10 via-transparent to-white/5", emoji: "❄️", count: 8 },
  alert: { bg: "from-rose-500/20 via-transparent to-rose-500/20", emoji: "⚠️", count: 4 },
};

export function TargetOverlay({ effect = "neon", active = true, label }: TargetOverlayProps) {
  if (!active) return null;
  const spec = EFFECT_STYLES[effect] ?? EFFECT_STYLES.neon;

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-30 overflow-hidden bg-gradient-to-br ${spec.bg}`}
      aria-hidden="true"
    >
      {Array.from({ length: spec.count }).map((_, i) => (
        <span
          key={i}
          className="absolute text-sm opacity-70 animate-pulse"
          style={{
            left: `${10 + ((i * 17) % 80)}%`,
            top: `${8 + ((i * 23) % 78)}%`,
            animationDelay: `${i * 180}ms`,
          }}
        >
          {spec.emoji}
        </span>
      ))}
      {label && (
        <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded-full bg-slate-950/80 border border-white/15 text-[10px] font-bold text-slate-200">
          {label}
        </div>
      )}
    </div>
  );
}
