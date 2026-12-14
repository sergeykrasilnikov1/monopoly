export interface WheelSegment {
  label: string;
  color?: string;
}

export interface WheelProps {
  segments: WheelSegment[];
  rotation?: number;
  spinning?: boolean;
  size?: number;
  onSpin?: () => void;
  disabled?: boolean;
  buttonLabel?: string;
}

const DEFAULT_PALETTE = ["#06b6d4", "#8b5cf6", "#10b981", "#f43f5e", "#f59e0b", "#3b82f6"];

export function Wheel({
  segments,
  rotation = 0,
  spinning = false,
  size = 132,
  onSpin,
  disabled = false,
  buttonLabel = "Крутить",
}: WheelProps) {
  const list = segments?.length
    ? segments
    : [
        { label: "+1000₽", color: "#0ea5e9" },
        { label: "Щит", color: "#8b5cf6" },
      ];
  const count = list.length;
  const step = 360 / count;
  const r = 46;

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative" style={{ width: size, height: size }}>
        <div className="absolute -top-1.5 left-1/2 -translate-x-1/2 z-10 w-0 h-0 border-l-[6px] border-r-[6px] border-t-[10px] border-l-transparent border-r-transparent border-t-amber-300 drop-shadow" />
        <svg
          viewBox="0 0 100 100"
          width={size}
          height={size}
          style={{
            transform: `rotate(${rotation}deg)`,
            transition: spinning ? "transform 2.4s cubic-bezier(0.15, 0.85, 0.25, 1)" : "transform 0.5s ease-out",
          }}
          className="drop-shadow-[0_0_12px_rgba(56,189,248,0.45)]"
        >
          {list.map((seg, idx) => {
            const a0 = ((idx * step - 90) * Math.PI) / 180;
            const a1 = (((idx + 1) * step - 90) * Math.PI) / 180;
            const x0 = 50 + r * Math.cos(a0);
            const y0 = 50 + r * Math.sin(a0);
            const x1 = 50 + r * Math.cos(a1);
            const y1 = 50 + r * Math.sin(a1);
            const largeArc = step > 180 ? 1 : 0;
            const mid = ((idx + 0.5) * step - 90) * (Math.PI / 180);
            const tx = 50 + r * 0.62 * Math.cos(mid);
            const ty = 50 + r * 0.62 * Math.sin(mid);
            return (
              <g key={idx}>
                <path
                  d={`M 50 50 L ${x0} ${y0} A ${r} ${r} 0 ${largeArc} 1 ${x1} ${y1} Z`}
                  fill={seg.color || DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length]}
                  stroke="#0f172a"
                  strokeWidth="1.2"
                />
                <text
                  x={tx}
                  y={ty}
                  fill="#ffffff"
                  fontSize="6.5"
                  fontWeight="800"
                  textAnchor="middle"
                  dominantBaseline="middle"
                >
                  {seg.label}
                </text>
              </g>
            );
          })}
          <circle cx="50" cy="50" r="8" fill="#0f172a" stroke="#38bdf8" strokeWidth="2" />
        </svg>
      </div>
      {onSpin && (
        <button
          type="button"
          disabled={disabled || spinning}
          onClick={onSpin}
          className="px-3 py-1 rounded-xl text-xs font-bold bg-gradient-to-r from-cyan-500 to-violet-500 hover:brightness-110 text-white shadow cursor-pointer disabled:opacity-45"
        >
          {spinning ? "Вращается…" : buttonLabel}
        </button>
      )}
    </div>
  );
}
