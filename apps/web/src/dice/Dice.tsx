import { throwDuration } from "../lib/animationDirector";
import { useLayoutEffect, useRef, useState } from "react";
import { Check, Palette } from "lucide-react";
import type { PublicGameState } from "@govnopoly/shared";
import { paintDie, skins, type Skin } from "./paint";

const storageKey = "govnopoly.dice";
export function useDiceSkin() {
  return useState<Skin>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved && Object.hasOwn(skins, saved)) return saved as Skin;
    } catch {
      /* Storage is optional. */
    }
    return "pearl";
  });
}

export function DicePicker({ skin, onChange }: { skin: Skin; onChange: (choice: Skin) => void }) {
  return (
    <section className="dice-picker">
      <div>
        <Palette size={16} /> Кубики <strong>{skins[skin].name}</strong>
      </div>
      <div role="group" aria-label="Оформление кубиков">
        {(Object.keys(skins) as Skin[]).map((key) => (
          <button
            key={key}
            type="button"
            title={skins[key].name}
            aria-label={skins[key].name}
            aria-pressed={key === skin}
            onClick={() => {
              onChange(key);
              try {
                localStorage.setItem(storageKey, key);
              } catch {
                /* Session only. */
              }
            }}
          >
            <DiceCanvas skin={key} values={[5]} preview />
            {key === skin && <Check size={12} />}
          </button>
        ))}
      </div>
    </section>
  );
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));

// Successive parabolic hops lose height on each contact.
function bounce(t: number) {
  const [a, b, h] = t < 0.54 ? [0, 0.54, 1] : t < 0.83 ? [0.54, 0.83, 0.35] : [0.83, 1, 0.09];
  const u = (t - a) / (b - a);
  return 4 * u * (1 - u) * h;
}

function impact(c: CanvasRenderingContext2D, x: number, y: number, size: number, t: number) {
  const age = (t - 0.54) / 0.37;
  if (age <= 0 || age >= 1) return;
  c.save();
  c.translate(x, y);
  c.scale(size, size);
  c.globalAlpha = (1 - age) ** 2;
  c.strokeStyle = "#ffe4a7";
  c.lineWidth = 0.04;
  c.beginPath();
  c.ellipse(0, 0, 1 + age * 1.35, 0.32 + age * 0.3, 0, 0, Math.PI * 2);
  c.stroke();
  c.fillStyle = "#fff2b9";
  for (let i = 0; i < 8; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    c.save();
    c.translate(side * (0.75 + age * (i * 0.17 + 1)), -Math.sin(age * Math.PI) * (0.65 + (i % 4) * 0.5));
    c.rotate(0.4 + age * 2);
    c.fillRect(-0.055, -0.1, 0.11, 0.2);
    c.restore();
  }
  c.restore();
}

type CanvasProps = { skin: Skin; values: number[]; sides?: number; start?: number; preview?: boolean };
export function DiceCanvas({ skin, values, sides = 6, start = 0, preview = false }: CanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = values.slice(0, 6).join(",");
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const c = canvas.getContext("2d");
    if (!c) return;
    const faces = key.split(",").map(Number);
    let frame = 0;
    let w = 0,
      h = 0;
    function render(now: number) {
      if (!w || !h || !c) return;
      c.clearRect(0, 0, w, h);
      const count = faces.length;
      c.save();
      const height = preview ? h : h / 1.42;
      c.translate(0, (h - height) / 2);
      const size = Math.min(height * (preview ? 0.295 : 0.259), w / (count * 3.54 + 0.25));
      for (let i = 0; i < count; i++) {
        const t = start ? clamp((now - start - i * 48) / 940) : 1;
        const lift = bounce(t);
        const side = i % 2 === 0 ? 1 : -1;
        const lane = i - (count - 1) / 2;
        const drift = count <= 2 ? side * 0.28 * Math.sin(t * 2 * Math.PI) * (1 - t) : 0;
        const x = w / 2 + size * (lane * 3.36 + drift);
        const base = height * (preview ? 0.49 : 0.51) + size * ((count === 2 ? -side * 0.16 : 0) + 0.52 * (1 - t) ** 2);
        const y = base - lift * size * 0.99;
        c.save();
        c.translate(x, base + size * 1.16);
        c.scale(size * (1.67 + lift * 0.26), size * (0.47 + lift * 0.14));
        const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
        g.addColorStop(0, "rgba(0,3,12," + (0.8 - 0.54 * lift) + ")");
        g.addColorStop(1, "rgba(0,0,0,0)");
        c.fillStyle = g;
        c.fillRect(-1, -1, 2, 2);
        c.restore();
        impact(c, x, base + size * 1.14, size, t);
        c.save();
        const s = size * (1 + 0.09 * lift);
        c.translate(x, y);
        c.scale(s, s);
        const spin = (1 - t) ** 2 * (11 + ((faces[i] + i) % 4)) + Math.sin(3 * Math.PI * t) * (1 - t) * 0.72;
        paintDie(c, skin, faces[i], sides, spin * (i % 2 ? -1 : 1), side, side * -0.22);
        c.restore();
      }
      c.restore();
      if (start && now - start < throwDuration(count)) frame = requestAnimationFrame(render);
    }
    function resize() {
      cancelAnimationFrame(frame);
      const ratio = Math.min(2.5, Math.max(1.5, window.devicePixelRatio));
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      c!.setTransform(ratio, 0, 0, ratio, 0, 0);
      render(performance.now());
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [skin, key, sides, start, preview]);
  return <canvas ref={ref} aria-hidden="true" />;
}

export function DiceStage({
  state,
  skin,
  start,
  showSingle,
  who,
}: {
  state: PublicGameState;
  skin: Skin;
  start: number;
  showSingle: boolean;
  who: string;
}) {
  const { dice, phase, rules } = state;
  const single = phase === "order" || showSingle;
  const result = dice?.length && (state.rollPath.length || single || start) ? dice : null;
  const numeric = !single && rules.diceSides !== 6;
  const values =
    result ??
    Array.from({ length: single ? 1 : rules.diceCount }, (_, i) => Math.min(rules.diceSides, [5, 3, 4, 2, 1, 6][i]));
  const sum = result?.reduce((a, b) => a + b, 0);
  const isDouble = result && result.length > 1 && result.every((n) => n === result[0]);
  return (
    <div className="dice-stage" data-moving={!!start}>
      <div className="table-caption">
        {phase === "order" ? "Жребий" : !state.started ? "Комната" : state.winner ? "Победитель" : "Круг " + state.round}
      </div>
      <h2>{who}</h2>
      <div className="dice-space">
        <DiceCanvas values={values} skin={skin} start={start} sides={single ? 6 : rules.diceSides} />
      </div>
      <div className="roll-total" role="status" aria-label="Результат броска" data-double={!!isDouble}>
        {!start && result ? (
          <span>
            {isDouble ? "Дубль · " : ""}
            {result.join(" + ")}
            {result.length > 1 ? " = " + sum : ""}
          </span>
        ) : !start && numeric ? (
          <span>
            {values.length} × D{rules.diceSides}
          </span>
        ) : null}
      </div>
    </div>
  );
}
