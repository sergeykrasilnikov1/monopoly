import type { CenterPanelsProps } from "./CenterPanels";
import { useEffect, useState } from "react";
import { fmtMoney, describeLaw, parseLawSpec, type LawPreview, type LawSpec, type PlayerState } from "@govnopoly/shared";
import { api } from "../lib/api";
import { Demo } from "../laws/MiniGame";
import { Dialog } from "../laws/Dialog";
import { Active } from "../laws/Active";
import { Library } from "../laws/Library";
import { Editor, wilder } from "../laws/Editor";

type Props = Pick<CenterPanelsProps, "state" | "busy" | "onAction" | "onFixLaw" | "onProposeLaw" | "onClose"> & {
  me: PlayerState;
};
const sources = { local: "Конструктор", cache: "Кеш", model: "ИИ", preset: "Библиотека", custom: "ИИ · особые правила" };
const examples = [
  "Колесо фортуны",
  "Робин Гуд 10%",
  "Аренда ×2 на два круга",
  "Соседние порталы",
  "Биржевой крах",
  "Заморозь 3 компании",
];
export function LawsPanel(props: Props) {
  const { state, me, busy, onClose, onProposeLaw } = props;
  const [idea, write] = useState("");
  const [tab, select] = useState(0);
  const [query, search] = useState("");
  const [preview, setPreview] = useState<LawPreview>();
  const [revision, bind] = useState(-1);
  const [spec, setSpec] = useState<LawSpec>();
  const [stage, progress] = useState("");
  const [error, warn] = useState("");
  const waiting = !!stage;
  const last = state.lawCooldowns[me.color];
  const cooldown = last == null ? 0 : state.rules.lawCooldownRounds - state.round + last;
  const cost = state.rules.lawCost;
  const reason =
    me.lost || me.color !== state.turn || !state.started || state.phase !== "roll" || state.trade
      ? "Внесение доступно в свой ход до броска, вне сделки."
      : cooldown > 0
        ? "До следующего проекта · " + cooldown + " кр."
        : me.cash < cost
          ? "Для голосования нужно " + fmtMoney(cost) + " ₽."
          : "";
  const blocked = waiting || busy || !!reason;
  useEffect(() => {
    if (!waiting) return;
    let active = true;
    const timer = setInterval(
      () =>
        void api
          .lawProgress(state.roomId)
          .then((r) => {
            if (active && r.stage) progress(r.stage);
          })
          .catch(() => {}),
      600,
    );
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [waiting, state.roomId]);
  function edit(next?: LawSpec) {
    setSpec(next);
    setPreview(undefined);
    warn("");
    select(0);
  }
  async function prepare(request: Parameters<typeof api.previewLaw>[2]) {
    warn("");
    progress("Проверяем проект");
    try {
      const result = await api.previewLaw(state.roomId, state.revision, request);
      setPreview(result);
      setSpec(result.plan.spec);
      bind(state.revision);
      select(0);
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      progress("");
    }
  }
  async function submit() {
    if (!preview || blocked) return;
    progress("Начинаем голосование");
    try {
      if (await onProposeLaw(preview.plan.id)) onClose();
      else {
        bind(-1);
        warn("Не удалось внести проект. Повторите проверку.");
      }
    } finally {
      progress("");
    }
  }
  const stale = preview && revision !== state.revision;
  const plan = preview?.plan;
  let validation = "";
  if (spec && !preview) {
    try {
      parseLawSpec(spec);
    } catch (e) {
      validation = e instanceof Error ? e.message : String(e);
    }
  }
  const retry = spec ? { spec } : plan?.presetId ? { presetId: plan.presetId } : { prompt: idea };
  return (
    <Dialog title="ИИ-законы" onClose={onClose}>
      <nav className="law-line">
        {["Проект", "Действуют · " + state.laws.length, "Библиотека"].map((label, i) => (
          <button
            key={i}
            disabled={waiting}
            aria-pressed={tab === i}
            onClick={() => {
              select(i);
              search("");
              warn("");
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab !== 1 && reason && <p className="text-amber-200">{reason}</p>}
      {tab === 1 && <Active {...props} edit={edit} />}
      {tab === 2 && <Library query={query} blocked={blocked} open={(presetId) => void prepare({ presetId })} />}
      {tab === 0 && (
        <>
          {!spec && !plan ? (
            <>
              <textarea
                autoFocus
                value={idea}
                disabled={waiting}
                maxLength={300}
                rows={3}
                onChange={(e) => write(e.target.value)}
                placeholder="Опишите идею закона. Например, удвой аренду на два круга"
              />
              <div className="law-line">
                {examples.map((text) => (
                  <button key={text} disabled={waiting} onClick={() => write(text)}>
                    {text}
                  </button>
                ))}
              </div>
              <div className="law-line">
                <button
                  className="btn btn--violet"
                  disabled={blocked || idea.trim().length < 4}
                  onClick={() => void prepare({ prompt: idea })}
                >
                  Предпросмотр
                </button>
                <button
                  className="btn btn--secondary"
                  disabled={waiting}
                  onClick={() => edit(parseLawSpec({ version: 1, game: { type: "wheel" } }))}
                >
                  Конструктор
                </button>
                {idea.trim() && (
                  <button
                    disabled={waiting}
                    onClick={() => {
                      search(idea.slice(0, 120));
                      select(2);
                    }}
                  >
                    Найти похожие
                  </button>
                )}
              </div>
              <p>
                Предпросмотр бесплатный. Внесение на голосование стоит {fmtMoney(cost)} ₽. Одновременно действует до{" "}
                {state.rules.maxActiveLaws} законов. У вас {me.vetoTokens} вето.
              </p>
            </>
          ) : (
            <>
              <article className="law-theme" data-theme={spec?.theme}>
                <div className="law-line">
                  <strong>{spec?.title ?? plan?.title}</strong>
                  <small>{spec?.rounds ?? plan?.rounds} кр.</small>
                </div>
                <p>{validation || (spec ? describeLaw(spec) : plan?.summary)}</p>
                {plan?.drawback && <p className="text-amber-200">{plan.drawback}</p>}
                {!validation && spec?.game && (
                  <Demo key={JSON.stringify(spec.game)} me={me} players={state.players} game={spec.game} />
                )}
              </article>
              {preview && (
                <>
                  <small>
                    {sources[preview.source]} · {preview.timing.total} мс · Симуляция {preview.timing.simulation} мс{" "}
                    {preview.modelCalls > 0 && (
                      <>· ИИ {(preview.timing.model ?? 0) + (preview.timing.implementation ?? 0)} мс · Вызовов {preview.modelCalls}</>
                    )}
                  </small>
                  <p className="text-emerald-300">{plan?.compatibility}</p>

                  {stale && <p>Партия изменилась. Проверьте проект ещё раз.</p>}
                </>
              )}
              {spec && (
                <details open={!preview}>
                  <summary>Настроить правила</summary>
                  <fieldset disabled={waiting}>
                    <Editor spec={spec} onChange={edit} />
                  </fieldset>
                </details>
              )}
              <div className="law-line">
                {preview && !stale ? (
                  <button disabled={blocked} className="btn btn--violet" onClick={() => void submit()}>
                    Внести закон · {fmtMoney(cost)} ₽
                  </button>
                ) : (
                  <button
                    disabled={blocked || !!validation}
                    className="btn btn--violet"
                    onClick={() => void prepare(retry)}
                  >
                    Проверить проект
                  </button>
                )}
                {spec && (
                  <button className="btn btn--secondary" disabled={waiting} onClick={() => edit(wilder(spec))}>
                    Сделать безумнее
                  </button>
                )}
                <button disabled={waiting} onClick={() => edit()}>
                  К идее
                </button>
              </div>
            </>
          )}
        </>
      )}
      {waiting && <p role="status">{stage}…</p>}
      {error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
