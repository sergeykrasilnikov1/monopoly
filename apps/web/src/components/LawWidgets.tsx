import { GameShelf } from "../laws/MiniGame";
import { lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { fmtMoney, type PublicGameState, type PlayerState } from "@govnopoly/shared";
import { LawIcons, LawUI } from "./LawUIKit";

const WidgetFrame = lazy(() => import("./WidgetFrame"));

export interface WidgetProps {
  slot: "banner" | "center" | "overlay" | "board" | "viewport";
  state: PublicGameState;
  me: PlayerState | null;
  clockOffsetSec?: number;
  onLawAction: (lawId: string, name: string, payload?: Record<string, unknown>) => Promise<void>;
  onShake: () => void;
  onToast?: (title: string, text?: string) => void;
}

export function LawWidgetsSlot(props: WidgetProps) {
  const { state, slot, me, onLawAction } = props;
  const widgets = state.laws.map(law => {
    if (law.spec) return null;
    const key = law.id + ":" + law.createdAt;
    if (law.effect && slot === "banner") {
      if (law.effect === "goldenDice") return (
        <div key={key} className="flex items-center justify-center gap-2 text-amber-200 text-xs font-semibold">
          <LawIcons.Dices size={16} /> Золотые кубики · 3×d6 · совпадение даёт +500 ₽
        </div>
      );
      if (law.effect === "wheel") {
        const last = law.storage.lastResult as { player: string; delta: number } | null;
        const spun = me && (law.storage.spunRound as Record<string, number>)?.[me.color] === state.round;
        return (
          <div key={key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-violet-950/70 border border-violet-400/40 text-xs">
            <b>🎡 Колесо Фортуны</b>
            {last && <span>{last.player} {last.delta >= 0 ? "+" : ""}{fmtMoney(last.delta)} ₽</span>}
            {me && !me.lost && <LawUI.Button size="sm" variant="gold" disabled={!!spun}
              onClick={() => void onLawAction(law.id, "spin_wheel")}>{spun ? "Уже крутили" : "Крутить!"}</LawUI.Button>}
          </div>
        );
      }
    }
    if (!law.uiCompiled || law.effect) return null;
    const position = /\bslot\s*:\s*["'](center|overlay|board|viewport|banner)["']/.exec(law.uiCompiled)?.[1] ?? "banner";
    if (position !== slot) return null;
    return <Suspense key={key} fallback={null}><WidgetFrame {...props} law={law} /></Suspense>;
  });
  return slot === "viewport" ? createPortal(widgets, document.body) : <>{slot==="banner" && <GameShelf {...props}/>}{widgets}</>;
}
