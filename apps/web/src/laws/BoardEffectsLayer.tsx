import { useLayoutEffect, useRef } from "react";
import { PLAYER_COLORS, type LawMemory, type PublicGameState } from "@govnopoly/shared";

type Point = { x: number; y: number };
type Props = { state: PublicGameState; animate: boolean; coords: Map<number, Point> };
const icons: Record<string, string> = { freeze: "❄", trap: "⚠", treasure: "💰", portal: "◉", adjacentPortal: "◉" };

export function BoardEffectsLayer({ state, animate, coords }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const last = useRef(coords);
  const trails = useRef<Array<Point & { time: number; color: string }>>([]);
  const event = useRef({ id: "", time: 0 });
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const motion = animate && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const now = performance.now();
    const fx =
      state.fx.find((f) => f.type === "banner" && typeof f.payload.amount === "number") ??
      state.fx.find((f) => f.payload.reason === "law_activated");
    if (fx && fx.id !== event.current.id) event.current = { id: fx.id, time: now };
    for (const p of state.players) {
      const old = last.current.get(p.id),
        point = coords.get(p.id);
      if (old && point && (old.x !== point.x || old.y !== point.y))
        trails.current.push({ ...old, time: now, color: PLAYER_COLORS[p.color] });
    }
    last.current = coords;
    const ops = state.laws.flatMap((l) => l.spec?.ops ?? []);
    const rate = ops.filter((o) => o.type === "rent").reduce((a, o) => (a * o.value) / 100, 1);
    const crisis = ops.some((o) => o.type === "marketCrash");
    const marks = new Map<number, string[]>();
    for (const law of state.laws) {
      if (!law.spec) continue;
      for (const [kind, positions] of Object.entries((law.storage as LawMemory).marks ?? {})) {
        for (const pos of positions) marks.set(pos, [...(marks.get(pos) ?? []), kind]);
      }
    }
    const pulse = [...marks.values()].some((list) => list.some((k) => /portal/i.test(k)));
    let cells: Array<{ pos: number; x: number; y: number; w: number; h: number }> = [];
    let frame = 0,
      prev = 0;
    const player = (color: unknown) => coords.get(state.players.find((p) => p.color === color)?.id ?? -1);
    function paint(c: CanvasRenderingContext2D, t: number) {
      c.clearRect(0, 0, canvas.width, canvas.height);
      c.textAlign = "center";
      c.textBaseline = "middle";
      for (const { pos, x, y, w, h } of cells) {
        const kinds = marks.get(pos) ?? [];
        const size = Math.min(w, h);
        if (crisis || kinds.includes("freeze")) {
          c.fillStyle = kinds.includes("freeze") ? "#63daff55" : "#610d2350";
          c.fillRect(x, y, w, h);
        }
        if (rate > 1 && state.board[pos]?.owner != null && !kinds.includes("freeze")) {
          c.fillStyle = "#852e28";
          c.fillRect(x, y, w * 0.62, size * 0.25);
          c.fillStyle = "#ffe0ab";
          c.font = "bold " + size * 0.2 + "px sans-serif";
          c.fillText("×" + Number(rate.toFixed(2)), x + w * 0.31, y + size * 0.135);
        }
        kinds.forEach((kind, i) => {
          const r = size * 0.2,
            cx = x + w - r - i * r * 1.7,
            cy = y + r;
          c.beginPath();
          c.arc(cx, cy, r, 0, Math.PI * 2);
          c.fillStyle = "#130e29";
          c.fill();
          c.fillStyle = kind === "freeze" ? "#81ecff" : kind === "trap" ? "#ff9573" : "#d1abff";
          c.font = "bold " + size * 0.3 + "px sans-serif";
          c.fillText(icons[kind], cx, cy);
          if (/portal/i.test(kind)) {
            c.strokeStyle = "#c68cff";
            c.lineWidth = 2;
            const a = motion ? t / 240 : 0;
            for (let j = 0; j < 3; j++) {
              c.beginPath();
              c.arc(cx, cy, r + 2, a + j * 2.1, a + j * 2.1 + 1.4);
              c.stroke();
            }
          }
        });
      }
      if (!motion) return;
      trails.current = trails.current.filter((p) => t - p.time < 550);
      for (const p of trails.current) {
        c.globalAlpha = (1 - (t - p.time) / 550) * 0.55;
        c.fillStyle = p.color;
        c.beginPath();
        c.arc(p.x, p.y, 6, 0, Math.PI * 2);
        c.fill();
      }
      c.globalAlpha = 1;
      const age = (t - event.current.time) / 1600;
      if (fx && age < 1) {
        c.save();
        c.globalAlpha = Math.min(1, (1 - age) * 4);
        const start = player(fx.payload.from),
          end = player(fx.payload.to);
        if (start && end) {
          c.fillStyle = "#ffdf6c";
          c.font = "bold 16px sans-serif";
          for (let i = 0; i < 6; i++) {
            const f = Math.max(0, Math.min(1, age * 1.5 - i * 0.09));
            c.fillText("₽", start.x + (end.x - start.x) * f, start.y + (end.y - start.y) * f - Math.sin(Math.PI * f) * 55);
          }
        } else if (fx.payload.reason === "law_activated") {
          const w = canvas.clientWidth;
          c.translate(w / 2, canvas.clientHeight * 0.35);
          c.rotate(-0.12);
          const scale = ((1 + Math.max(0, 0.15 - age) * 3) * w) / 680;
          c.scale(scale, scale);
          c.strokeStyle = "#f7cb70";
          c.lineWidth = 3;
          c.fillStyle = "#171126ed";
          c.fillRect(-120, -28, 240, 56);
          c.strokeRect(-120, -28, 240, 56);
          c.fillStyle = "#f7cb70";
          c.font = "bold 19px sans-serif";
          c.fillText("ЗАКОН ПРИНЯТ", 0, -8);
          c.font = "13px sans-serif";
          c.fillText(String(fx.payload.title), 0, 13, 218);
        }
        c.restore();
      }
      if (pulse || trails.current.length || (fx && age < 1)) frame = requestAnimationFrame(tick);
    }
    function tick(t: number) {
      if (t - prev < 32) {
        frame = requestAnimationFrame(tick);
        return;
      }
      prev = t;
      paint(ctx!, t);
    }
    function resize() {
      cancelAnimationFrame(frame);
      const bounds = canvas.getBoundingClientRect(),
        ratio = Math.min(2, devicePixelRatio);
      canvas.width = bounds.width * ratio;
      canvas.height = bounds.height * ratio;
      ctx!.setTransform(ratio, 0, 0, ratio, 0, 0);
      cells = Array.from(canvas.parentElement!.querySelectorAll<HTMLElement>("[data-pos]"), (el) => {
        const rect = el.getBoundingClientRect();
        return { pos: Number(el.dataset.pos), x: rect.x - bounds.x, y: rect.y - bounds.y, w: rect.width, h: rect.height };
      });
      paint(ctx!, performance.now());
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [state, coords, animate]);
  return <canvas aria-hidden="true" ref={ref} className="absolute inset-0 pointer-events-none w-full h-full z-[19]" />;
}
