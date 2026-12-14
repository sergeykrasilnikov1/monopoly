import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicGameState } from "@govnopoly/shared";
import { fireConfetti, playSound } from "../lib/fx";

export function useRoomEffects(userId: number) {
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const active = timers.current;
    return () => {
      active.forEach((id) => clearTimeout(id));
      active.clear();
    };
  }, []);
  const later = useCallback((run: () => void, delay: number) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id);
      run();
    }, delay);
    timers.current.add(id);
  }, []);
  const [shaking, setShaking] = useState(false);
  const [flashingTiles, setFlashingTiles] = useState<Record<number, string>>({});
  const [cashDeltas, setCashDeltas] = useState<Array<{ id: string; color: number; delta: number }>>([]);
  const [toasts, setToasts] = useState<Array<{ id: string; title: string; text?: string }>>([]);
  const [eventBanner, setEventBanner] = useState<PublicGameState["lastEvent"]>(null);

  const seenFxRef = useRef<Set<string>>(new Set());
  const triggerShake = useCallback(() => {
    setShaking(true);
    later(() => setShaking(false), 500);
  }, [later]);

  const showEffects = useCallback(
    (previous: PublicGameState, incoming: PublicGameState, animate: boolean) => {
      if (incoming.lastEvent && incoming.lastEvent.id !== previous.lastEvent?.id) {
        setEventBanner(incoming.lastEvent);
        later(() => setEventBanner((cur) => (cur?.id === incoming.lastEvent?.id ? null : cur)), 5000);
      }

      // FX events emitted by engine or laws
      const effects = incoming.events?.flatMap((event) => (event.type === "EFFECT" ? [event.effect] : [])) ?? incoming.fx;
      for (const fx of effects) {
        if (seenFxRef.current.has(fx.id)) continue;
        seenFxRef.current.add(fx.id);
        if (seenFxRef.current.size > 200) seenFxRef.current.clear();

        if (fx.type === "confetti") {
          if (animate) fireConfetti(fx.payload.reason === "winner");
          playSound(fx.payload.reason === "winner" ? "win" : "law");
        } else if (fx.type === "shake") {
          if (animate) triggerShake();
          playSound("alarm");
        } else if (fx.type === "sound") {
          playSound((fx.payload.kind as "coin" | "dice" | "law" | "win" | "alarm" | "click") ?? "click");
        } else if (fx.type === "flash_tile") {
          const pos = Number(fx.payload.pos);
          const color = String(fx.payload.color || "#34d399");
          setFlashingTiles((prev) => ({ ...prev, [pos]: color }));
          later(() => {
            setFlashingTiles((prev) => {
              const copy = { ...prev };
              delete copy[pos];
              return copy;
            });
          }, 1200);
        } else if (fx.type === "cash_delta") {
          const color = Number(fx.payload.color);
          const delta = Number(fx.payload.delta);
          if (delta !== 0) {
            if (delta > 0) playSound("coin");
            setCashDeltas((prev) => [...prev, { id: fx.id, color, delta }]);
            later(() => setCashDeltas((prev) => prev.filter((x) => x.id !== fx.id)), 2000);
          }
        } else if (fx.type === "toast") {
          const targetColor = fx.payload.targetColor;
          const myPlayer = incoming.players.find((p) => p.id === userId);
          if (targetColor === undefined || targetColor === null || myPlayer?.color === Number(targetColor)) {
            const toast = {
              id: fx.id,
              title: String(fx.payload.title || "Событие"),
              text: fx.payload.text ? String(fx.payload.text) : undefined,
            };
            setToasts((prev) => [...prev.slice(-2), toast]);
            later(() => setToasts((prev) => prev.filter((t) => t.id !== fx.id)), 4500);
          }
        }
      }
    },
    [triggerShake, userId, later],
  );

  const pushToast = useCallback(
    (title: string, text?: string) => {
      const id = `local-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      setToasts((prev) => [...prev.slice(-2), { id, title, text }]);
      later(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
    },
    [later],
  );

  return {
    shaking,
    flashingTiles,
    cashDeltas,
    toasts,
    eventBanner,
    setEventBanner,
    triggerShake,
    pushToast,
    showEffects,
  };
}
