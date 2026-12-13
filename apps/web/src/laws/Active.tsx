import { useState } from "react";
import type { LawSpec, PlayerState } from "@govnopoly/shared";
import type { CenterPanelsProps } from "../components/CenterPanels";
export function Active({
  state,
  me,
  busy,
  onFixLaw,
  onAction,
  edit,
}: Pick<CenterPanelsProps, "state" | "busy" | "onAction" | "onFixLaw"> & {
  me: PlayerState;
  edit: (spec: LawSpec) => void;
}) {
  const [fixingLawId, setFixingLawId] = useState<string | null>(null);
  const [fixFeedback, setFixFeedback] = useState("");
  const [fixSubmitting, setFixSubmitting] = useState(false);
  return (
    <>
      {state.laws.length === 0 ? (
        <p>Пока нет действующих законов.</p>
      ) : (
        <div className="stack pt-1">
          {state.laws.map((law) => {
            const canManage = state.creatorId === me.id || law.proposerColor === me.color;
            const isFixing = fixingLawId === law.id;
            return (
              <article
                key={law.id}
                className="card--sub border-violet-500/40 border-l-4 border-l-violet-400 bg-violet-950/35 space-y-1.5"
              >
                <div className="row row--between">
                  <strong className="text-xs text-violet-100">⚖️ {law.title}</strong>
                  <span className="badge badge--violet">{law.rounds} кр.</span>
                </div>
                <p className="text-xs text-slate-300">{law.summary}</p>
                {law.drawback && <p className="text-[11px] text-amber-300">🐒 Обезьянья лапа: {law.drawback}</p>}
                {canManage && (
                  <div className="row row--tight pt-0.5">
                    {law.spec ? (
                      <button className="btn btn--secondary btn--sm" onClick={() => edit(law.spec!)}>
                        В конструктор
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={fixSubmitting}
                        onClick={() => {
                          setFixingLawId(isFixing ? null : law.id);
                          setFixFeedback("");
                        }}
                        className="btn btn--secondary btn--sm"
                      >
                        🛠 {isFixing ? "Скрыть" : "Исправить"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy || fixSubmitting}
                      onClick={() => void onAction({ action: "repeal_law", lawId: law.id })}
                      className="btn btn--danger btn--sm"
                    >
                      ✕ Отменить
                    </button>
                  </div>
                )}
                {isFixing && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const clean = fixFeedback.trim();
                      if (clean.length < 3 || fixSubmitting) return;
                      setFixSubmitting(true);
                      try {
                        if (!(await onFixLaw(law.id, clean))) return;
                        setFixingLawId(null);
                        setFixFeedback("");
                      } finally {
                        setFixSubmitting(false);
                      }
                    }}
                    className="stack stack--tight pt-1"
                  >
                    <input
                      type="text"
                      value={fixFeedback}
                      onChange={(e) => setFixFeedback(e.target.value)}
                      maxLength={300}
                      placeholder="Что исправить? Например: сделай окно меньше и списывай сразу…"
                      className="input input--sm"
                    />
                    <button
                      type="submit"
                      disabled={fixSubmitting || fixFeedback.trim().length < 3}
                      className="btn btn--violet btn--sm self-start"
                    >
                      {fixSubmitting ? "ИИ чинит закон…" : "Применить правку"}
                    </button>
                  </form>
                )}
                <details className="text-[11px] text-emerald-300">
                  <summary className="cursor-pointer select-none">
                    {law.spec || law.effect ? "Показать шаблон" : "Показать код патча"}
                  </summary>
                  <pre className="mt-1.5 p-2 rounded-lg bg-slate-950 text-slate-200 overflow-x-auto text-[10px] leading-relaxed">
                    <code>
                      {[
                        law.spec
                          ? JSON.stringify(law.spec, null, 2)
                          : law.effect
                            ? JSON.stringify({ effect: law.effect })
                            : "",
                        law.code ? `// Backend Hooks (TS)\n${law.code}` : "",
                        law.uiCode ? `// Frontend React Widget (TSX)\n${law.uiCode}` : "",
                        law.css ? `/* CSS */\n${law.css}` : "",
                      ]
                        .filter(Boolean)
                        .join("\n\n")}
                    </code>
                  </pre>
                </details>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
