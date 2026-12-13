export interface SlotMachineProps {
  reels: string[];
  spinning?: boolean;
  title?: string;
  resultText?: string;
  onSpin?: () => void;
  disabled?: boolean;
  buttonLabel?: string;
}

export function SlotMachine({
  reels,
  spinning = false,
  title = "Слот-машина",
  resultText,
  onSpin,
  disabled = false,
  buttonLabel = "Крутить",
}: SlotMachineProps) {
  const symbols = reels?.length ? reels.slice(0, 5) : ["🍒", "💎", "7️⃣"];

  return (
    <div className="w-full rounded-xl bg-slate-950/85 border border-amber-400/50 px-3 py-2 flex flex-col items-center gap-1.5 shadow-lg">
      <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300">{title}</div>
      <div className="flex items-center justify-center gap-2">
        {symbols.map((sym, idx) => (
          <div
            key={idx}
            className={`w-10 h-10 rounded-lg bg-slate-900 border border-amber-400/40 flex items-center justify-center text-xl shadow-inner ${
              spinning ? "animate-bounce" : ""
            }`}
            style={spinning ? { animationDelay: `${idx * 90}ms` } : undefined}
          >
            {sym}
          </div>
        ))}
      </div>
      {resultText && <div className="text-[11px] font-semibold text-emerald-300">{resultText}</div>}
      {onSpin && (
        <button
          type="button"
          disabled={disabled || spinning}
          onClick={onSpin}
          className="px-3 py-1 rounded-xl text-xs font-bold bg-gradient-to-r from-amber-500 to-rose-500 hover:brightness-110 text-slate-950 shadow cursor-pointer disabled:opacity-45"
        >
          {spinning ? "Крутим…" : buttonLabel}
        </button>
      )}
    </div>
  );
}
