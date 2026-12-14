export interface SparklineProps {
  points: number[];
  color?: string;
  height?: number;
  label?: string;
  badge?: string;
}

export function Sparkline({ points, color = "#34d399", height = 42, label, badge }: SparklineProps) {
  const vals = points?.length >= 2 ? points : [100, 100];
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = Math.max(1, max - min);
  const coords = vals.map((v, i) => {
    const x = (i / (vals.length - 1)) * 200;
    const y = height - 4 - ((v - min) / span) * (height - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = coords[coords.length - 1].split(",");

  return (
    <div className="w-full rounded-xl bg-slate-950/80 border border-slate-700/60 px-2.5 py-1.5">
      {(label || badge) && (
        <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
          <span className="font-bold text-slate-200 truncate">{label}</span>
          {badge && (
            <span
              style={{ color, borderColor: color }}
              className="px-1.5 py-0.5 rounded-full border text-[10px] font-bold shrink-0"
            >
              {badge}
            </span>
          )}
        </div>
      )}
      <svg viewBox={`0 0 200 ${height}`} className="w-full" style={{ height }}>
        <polyline
          fill="none"
          stroke={color}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={coords.join(" ")}
        />
        <circle cx={last[0]} cy={last[1]} r="3" fill={color} />
      </svg>
    </div>
  );
}
