import {
  games,
  gameDefaults,
  gameThemes,
  operations,
  triggers,
  targets,
  themes,
  timedGames,
  choiceGames,
  type LawOp,
  type GameKind,
  type LawSpec,
  type Op,
} from "@govnopoly/shared";

const options = (items: Record<string, string>) =>
  Object.entries(items).map(([k, v]) => (
    <option key={k} value={k}>
      {v}
    </option>
  ));
function newOp(type: Op): LawOp {
  const rule = operations[type];
  const travel = type === "move" || type === "teleport";
  return {
    type,
    value: rule.initial,
    ...(rule.event ? ({ when: travel ? "turn" : "round", target: travel ? "actor" : "all" } as const) : {}),
  };
}
export function wilder(spec: LawSpec): LawSpec {
  const game = spec.game;
  const ops = spec.ops.slice();
  if (ops.length < 6 && !ops.some((op) => op.type === "lottery"))
    ops.push({ ...newOp("lottery"), target: "random", value: 1500 });
  return {
    ...spec,
    theme: spec.theme === "chaos" ? "cyber" : "chaos",
    ops,
    game: game && {
      ...game,
      rewards: game.rewards.map((v) => Math.min(game.type === "duel" ? 3000 : 5000, Math.max(-3000, Math.round(v * 1.35)))),
    },
  };
}
export function Editor({ spec, onChange }: { spec: LawSpec; onChange: (spec: LawSpec) => void }) {
  const { game, ops } = spec;
  const edit = (patch: Partial<LawSpec>) => onChange({ ...spec, ...patch });
  const changeGame = (type: GameKind) => {
    const auto = !spec.title || (game && spec.title === games[game.type]);
    edit(
      type
        ? {
            game: { type, rewards: gameDefaults[type], seconds: 30 },
            theme: gameThemes[type],
            title: auto ? games[type] : spec.title,
          }
        : { game: undefined },
    );
  };
  const rewards = (values: number[]) => game && edit({ game: { ...game, rewards: values } });
  const variable = game && (game.type === "wheel" || choiceGames.includes(game.type));
  return (
    <div className="law-editor">
      <div className="law-line">
        <label>
          Название
          <input maxLength={80} value={spec.title} onChange={(e) => edit({ title: e.target.value })} />
        </label>
        <label>
          Тема
          <select value={spec.theme} onChange={(e) => edit({ theme: e.target.value as LawSpec["theme"] })}>
            {options(themes)}
          </select>
        </label>
        <label>
          Круги
          <input type="number" min={1} max={8} value={spec.rounds} onChange={(e) => edit({ rounds: +e.target.value })} />
        </label>
      </div>
      <div className="law-line">
        <label>
          Мини-игра
          <select value={game?.type ?? ""} onChange={(e) => changeGame(e.target.value as GameKind)}>
            <option value="">Без игры</option>
            {options(games)}
          </select>
        </label>
        {game && timedGames.includes(game.type) && (
          <label>
            Секунды
            <input
              type="number"
              value={game.seconds}
              min={10}
              max={120}
              onChange={(e) => edit({ game: { ...game, seconds: +e.target.value } })}
            />
          </label>
        )}
      </div>
      {game && (
        <fieldset>
          <legend>Выплаты в ₽ · минус означает штраф</legend>
          <div className="law-line">
            {game.rewards.map((v, i) => (
              <input
                key={i}
                aria-label={"Выплата " + (i + 1)}
                type="number"
                min={-3000}
                max={5000}
                value={Number.isFinite(v) ? v : ""}
                onChange={(e) => rewards(game.rewards.map((n, j) => (j === i ? e.target.valueAsNumber : n)))}
              />
            ))}
            {variable && (
              <>
                <button
                  className="btn btn--secondary btn--sm"
                  disabled={game.rewards.length <= 2}
                  onClick={() => rewards(game.rewards.slice(0, -1))}
                >
                  −
                </button>
                <button
                  className="btn btn--secondary btn--sm"
                  disabled={game.rewards.length >= 8}
                  onClick={() => rewards([...game.rewards, 500])}
                >
                  +
                </button>
              </>
            )}
          </div>
        </fieldset>
      )}
      {ops.map((op, i) => {
        const rule = operations[op.type];
        const update = (patch: Partial<LawOp>) => edit({ ops: ops.map((v, j) => (i === j ? { ...v, ...patch } : v)) });
        return (
          <div key={op.type} className="law-line card--sub">
            <span>{rule.label}</span>
            {rule.min !== rule.max && (
              <label>
                {rule.min}–{rule.max}
                {rule.unit}
                <input
                  aria-label={rule.label}
                  type="number"
                  min={rule.min}
                  max={rule.max}
                  value={op.value}
                  onChange={(e) => update({ value: +e.target.value })}
                />
              </label>
            )}
            {rule.event && (
              <>
                <select
                  aria-label="Событие"
                  value={op.when}
                  onChange={(e) => update({ when: e.target.value as LawOp["when"] })}
                >
                  {options(triggers)}
                </select>
                <select
                  aria-label="Цель"
                  value={op.target}
                  onChange={(e) => update({ target: e.target.value as LawOp["target"] })}
                >
                  {options(targets)}
                </select>
              </>
            )}
            <button
              className="btn btn--secondary btn--sm"
              aria-label={"Удалить " + rule.label}
              onClick={() => edit({ ops: ops.filter((_, j) => j !== i) })}
            >
              ×
            </button>
          </div>
        );
      })}
      {ops.length < 6 && (
        <select
          aria-label="Добавить правило"
          value=""
          onChange={(e) => edit({ ops: [...ops, newOp(e.target.value as Op)] })}
        >
          <option value="" disabled>
            ＋ Добавить правило
          </option>
          {Object.entries(operations).map(([k, v]) => (
            <option key={k} value={k} disabled={ops.some((o) => o.type === k)}>
              {v.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
