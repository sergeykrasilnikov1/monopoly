import { useEffect, useRef, useState } from "react";
import {
  choiceGames,
  draw,
  games,
  gameRules,
  timedGames,
  type LawMemory,
  type LawSpec,
  type MiniGame,
  type PlayerState,
} from "@govnopoly/shared";
import { Wheel, Countdown, DuelArena, SlotMachine, Sparkline } from "../components/law-templates";
import type { WidgetProps } from "../components/LawWidgets";
import { Dialog } from "./Dialog";

interface People {
  me: PlayerState;
  players: PlayerState[];
}
type Input = { choice?: number; target?: number; bid?: number };
type Props = People & {
  game: MiniGame;
  memory: LawMemory;
  round: number;
  offset?: number;
  blocked?: boolean;
  play: (input: Input) => void;
};
const money = (n: number) => (n > 0 ? "+" : "") + n + " ₽";
const die = (n?: number) => (n ? "⚀⚁⚂⚃⚄⚅"[n - 1] : "?");

function Scratch({ onPlay, disabled }: { onPlay: () => void; disabled: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current!.getContext("2d")!;
    ctx.fillStyle = "#64748b";
    ctx.fillRect(0, 0, 200, 70);
    ctx.fillStyle = "white";
    ctx.font = "bold 15px sans-serif";
    ctx.fillText("Сотрите покрытие", 26, 40);
  }, []);
  return (
    <button disabled={disabled} onClick={onPlay} className="law-ticket">
      Открыть билет
      <canvas
        ref={ref}
        width={200}
        height={70}
        onPointerMove={(e) => {
          if (disabled || !e.buttons) return;
          const ctx = e.currentTarget.getContext("2d")!;
          ctx.globalCompositeOperation = "destination-out";
          ctx.beginPath();
          ctx.arc(e.nativeEvent.offsetX, e.nativeEvent.offsetY, 15, 0, Math.PI * 2);
          ctx.fill();
        }}
      />
    </button>
  );
}

function GameView({ game, memory: m, me, players, round, play, blocked, offset = 0 }: Props) {
  const { type, rewards } = game;
  const result = m.results?.[me.color] ?? m.lastResult;
  const done = m.played?.[me.color] === round;
  const rivals = players.filter((p) => !p.lost && p.color !== me.color);
  const [selected, select] = useState<number>();
  const rival = rivals.find((p) => p.color === (done ? result?.target : selected)) ?? rivals[0];
  const name = (color?: number) => players.find((p) => p.color === color)?.displayName;
  const [answer, setAnswer] = useState("");
  const [now, setNow] = useState(Date.now);
  const [spinning, setSpinning] = useState(false);
  const [angle, setAngle] = useState(result ? 360 - ((result.index + 0.5) * 360) / rewards.length : 0);
  const previous = useRef(result?.seq);
  useEffect(() => {
    if (!m.deadline) return;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [m.deadline]);
  useEffect(() => {
    if (!result || previous.current === result.seq) return;
    if (type === "wheel")
      setAngle((old) => 360 * (Math.ceil(old / 360) + 5) - ((result.index + 0.5) * 360) / rewards.length);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    previous.current = result.seq;
    setSpinning(true);
    const id = setTimeout(() => setSpinning(false), type === "wheel" ? 2400 : 650);
    return () => clearTimeout(id);
  }, [result?.seq, type, rewards.length]);
  const time = now + offset * 1000;
  const disabled = blocked || done || spinning || m.closed || (m.deadline !== undefined && time >= m.deadline);
  const bid = (m.highBid ?? 0) + 100;
  const action = (label: string, payload: Input = {}, locked = false) => (
    <button className="law-cta" disabled={disabled || locked} onClick={() => play(payload)}>
      {done ? (type === "wheel" ? "Уже крутили" : "Сыграно") : label}
    </button>
  );
  return (
    <div className="law-game">
      {m.deadline && <Countdown targetMs={m.deadline - offset * 1000} totalSec={game.seconds} />}
      {type === "wheel" && (
        <>
          <Wheel
            size={184}
            spinning={spinning}
            segments={rewards.map((n) => ({ label: String(n), color: n < 0 ? "#aa3053" : undefined }))}
            rotation={angle}
          />
          {action("Крутить!")}
        </>
      )}
      {type === "slots" && (
        <>
          <SlotMachine spinning={spinning} reels={(result?.dice ?? [1, 2, 3]).map((i) => ["🍒", "💎", "⭐", "🍋"][i])} />
          {action("Запустить")}
        </>
      )}
      {(type === "duel" || type === "bomb") && (
        <select aria-label="Соперник" disabled={disabled} value={rival?.color} onChange={(e) => select(+e.target.value)}>
          {rivals.map((p) => (
            <option key={p.color} value={p.color}>
              {p.displayName}
            </option>
          ))}
        </select>
      )}
      {type === "duel" && (
        <>
          <DuelArena
            left={{
              name: result?.player ?? me.displayName,
              color: result?.color ?? me.color,
              choice: die(result?.dice?.[0]),
            }}
            right={{ name: rival?.displayName ?? "—", color: rival?.color, choice: die(result?.dice?.[1]) }}
            stake={rewards[0]}
          />
          {action("Вызвать на дуэль", { target: rival?.color }, !rival)}
        </>
      )}
      {type === "dice" && (
        <>
          <div className={"law-dice " + (spinning ? "rolling" : "")}>
            {die(result?.dice?.[0])} · {die(result?.dice?.[1])}
          </div>
          {action("Бросить против банка")}
        </>
      )}
      {type === "bomb" && (
        <>
          <strong>⏳ Таймер у {name(m.holder)}</strong>
          {action("Передать", { target: rival?.color }, m.holder !== me.color || !rival || time < (m.passAt ?? 0))}
        </>
      )}
      {type === "auction" && (
        <>
          <b>🏆 Приз {rewards[0]} ₽</b>
          <span>
            {name(m.leader) ?? "Ставок пока нет"} · {m.highBid ?? 0} ₽
          </span>
          {action("Ставка " + bid + " ₽", { bid }, me.color === m.leader || bid > me.cash || bid > rewards[0])}
        </>
      )}
      {type === "market" && (
        <>
          <Sparkline points={m.prices ?? []} label="Курс" badge={String(m.prices?.at(-1) ?? 100)} />
          {!done && (
            <div className="law-line">
              {action("↗ Рост", { choice: 1 })}
              {action("↘ Спад", { choice: -1 })}
            </div>
          )}
        </>
      )}
      {type === "quiz" && (
        <div className="law-line">
          <label>
            {m.question?.join(" × ")} ={" "}
            <input type="number" disabled={disabled} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          </label>
          {action("Ответить", { choice: +answer }, !answer || !Number.isInteger(+answer))}
        </div>
      )}
      {type === "scratch" && !done && <Scratch disabled={!!disabled} onPlay={() => play({ choice: 0 })} />}
      {choiceGames.includes(type) && type !== "scratch" && (
        <div className="law-line">
          {rewards.map((_, i) => (
            <button
              className="law-card"
              aria-label={"Выбор №" + (i + 1)}
              key={i}
              disabled={disabled}
              onClick={() => play({ choice: i })}
            >
              {done && result?.text === "Выбор №" + (i + 1)
                ? money(result.delta)
                : type === "cards"
                  ? "♠"
                  : type === "chest"
                    ? "🔐"
                    : "🎁"}
            </button>
          ))}
        </div>
      )}
      <output aria-live="polite">
        {spinning
          ? "Розыгрыш…"
          : result
            ? result.player + " · " + result.text + " · " + money(result.delta)
            : m.closed
              ? "Игра завершена"
              : blocked
                ? "Доступно перед броском, вне сделки"
                : gameRules[type]}
      </output>
    </div>
  );
}

export function Demo({ game, me, players }: People & { game: MiniGame }) {
  const [iteration, restart] = useState(0);
  const [m, set] = useState<LawMemory>({});
  useEffect(() => {
    set({
      holder: me.color,
      question: [7, 9],
      prices: [100],
      deadline: timedGames.includes(game.type) ? Date.now() + game.seconds * 1000 : undefined,
    });
  }, [iteration, game, me.color]);
  function play(input: Input) {
    if (game.type === "bomb" || game.type === "auction") {
      const bomb = game.type === "bomb";
      const winner = players.find((p) => p.color === input.target) ?? me;
      return set({
        holder: input.target,
        highBid: input.bid,
        leader: me.color,
        closed: true,
        lastResult: {
          seq: 1,
          at: Date.now(),
          player: winner.displayName,
          color: winner.color,
          index: 0,
          text: bomb ? "Время вышло" : "Ставка " + input.bid + " ₽",
          delta: game.rewards[0] - (input.bid ?? 0),
        },
      });
    }
    const r = draw(game, input.choice, m.question, (a, b) => a + Math.floor(Math.random() * (b - a + 1)));
    set({
      ...m,
      played: { [me.color]: 1 },
      prices: [100, 100 + r.change],
      lastResult: {
        ...r,
        seq: 1,
        at: Date.now(),
        player: me.displayName,
        color: me.color,
        target: input.target,
        delta: r.amount,
      },
    });
  }
  return (
    <div className="law-demo">
      <strong>Пробная игра · без списаний</strong>
      <GameView key={iteration} game={game} memory={m} me={me} players={players} round={1} play={play} />
      <button className="btn btn--secondary btn--sm" onClick={() => restart((n) => n + 1)}>
        Начать заново
      </button>
    </div>
  );
}

export function VoteDemo({ spec, ...people }: People & { spec: LawSpec }) {
  const [open, show] = useState(false);
  if (!spec.game) return null;
  return (
    <>
      <button className="btn btn--secondary btn--sm" onClick={() => show(true)}>
        Попробовать игру
      </button>
      {open && (
        <Dialog title={spec.title} onClose={() => show(false)}>
          <div className="law-theme" data-theme={spec.theme}>
            <Demo {...people} game={spec.game} />
          </div>
        </Dialog>
      )}
    </>
  );
}

export function GameShelf({ state, me, clockOffsetSec, onLawAction }: WidgetProps) {
  const list = state.laws.filter((l) => l.spec?.game);
  const [id, select] = useState("");
  const [open, show] = useState(false);
  const law = list.find((l) => l.id === id) ?? list[0];
  if (!me || !law?.spec?.game) return null;
  const game = law.spec.game;
  const memory: LawMemory = law.storage;
  const done = memory.played?.[me.color] === state.round;
  const blocked = me.lost || !!state.trade || state.phase !== "roll";
  const play = (payload: Input) =>
    void onLawAction(law.id, game.type === "wheel" ? "spin_wheel" : "play", { round: state.round, ...payload });
  const result = memory.results?.[me.color] ?? memory.lastResult;
  const tabs = list.length > 1 && (
    <div className="law-line">
      {list.map((l) => (
        <button key={l.id} aria-pressed={l.id === law.id} onClick={() => select(l.id)}>
          {games[l.spec!.game!.type]}
        </button>
      ))}
    </div>
  );
  return (
    <div className="law-theme law-shelf" data-theme={law.spec.theme}>
      {tabs}
      <div className="law-line">
        {game.type === "wheel" && (
          <div className="law-mini-wheel">
            <Wheel
              size={54}
              segments={game.rewards.map((n) => ({ label: String(n) }))}
              spinning={!!result}
              rotation={result ? 360 * 4 - ((result.index + 0.5) * 360) / game.rewards.length : 0}
            />
          </div>
        )}
        <button onClick={() => show(true)}>{games[game.type]} ↗</button>
        {result && (
          <small>
            {result.player} · {money(result.delta)}
          </small>
        )}
        {memory.deadline && <Countdown targetMs={memory.deadline - (clockOffsetSec ?? 0) * 1000} totalSec={game.seconds} />}
        {game.type === "wheel" ? (
          <button className="law-cta" disabled={done || blocked} onClick={() => play({})}>
            {done ? "Уже крутили" : "Крутить!"}
          </button>
        ) : (
          <button className="law-cta" onClick={() => show(true)}>
            {done || memory.closed ? "Результат" : memory.holder === me.color ? "Ваш таймер!" : "Играть"}
          </button>
        )}
      </div>
      {open && (
        <Dialog title={law.title} onClose={() => show(false)}>
          <div className="law-theme" data-theme={law.spec.theme}>
            {tabs}
            <p>{law.summary}</p>
            <GameView
              key={law.id + ":" + state.round}
              game={game}
              me={me}
              players={state.players}
              round={state.round}
              memory={memory}
              play={play}
              blocked={blocked}
              offset={clockOffsetSec}
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}
