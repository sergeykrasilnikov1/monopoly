import { playSound } from "../lib/fx";
import { AnimationDirector, type AnimationFrame } from "../lib/animationDirector";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyRoomUpdate, type GameAction, type PublicGameState, type RoomUpdate } from "@govnopoly/shared";
import { api } from "../lib/api";

export function useRoomConnection(
  roomName: string,
  onNavigateLobby: () => void,
  onNavigateRoom: (name: string) => void,
  showEffects: (previous: PublicGameState, incoming: PublicGameState, animate: boolean) => void,
  fullAnimation: boolean,
) {
  const [animation, setAnimation] = useState<AnimationFrame | null>(null);
  const state = animation?.state;
  const director = useMemo(
    () => new AnimationDirector(setAnimation, showEffects, () => playSound("dice")),
    [showEffects],
  );
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      const enabled = fullAnimation && !query.matches && !document.hidden;
      director.setEnabled(enabled);
      setAnimate(enabled);
    };
    update();
    query.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      query.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [director, fullAnimation]);
  const [connected, setConnected] = useState(false);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [clockOffsetSec, setClockOffsetSec] = useState(0);
  const currentState = useRef<PublicGameState | null>(null);
  const applyIncomingState = useCallback(
    (incoming: PublicGameState, snapshot = false) => {
      const previous = currentState.current;
      if (previous?.roomId === incoming.roomId && incoming.version < previous.version) return;
      if (incoming.serverTime) {
        setClockOffsetSec(incoming.serverTime - Date.now() / 1000);
      }
      if (!snapshot && previous?.roomId === incoming.roomId && incoming.version === previous.version) return;
      currentState.current = incoming;
      director.receive(snapshot ? { ...incoming, fx: [], events: [] } : incoming, snapshot);
    },
    [director],
  );

  // Initial room lookup + WebSocket lifecycle
  useEffect(() => {
    let closed = false;
    let socket: WebSocket | null = null;
    let pingTimer: number | undefined;
    let retryTimer: number | undefined;
    let retryDelay = 500;

    currentState.current = null;
    director.clear();
    setAnimation(null);
    setPingMs(null);

    async function boot() {
      try {
        const { state: initial } = await api.getRoomByName(roomName);
        if (closed) return;
        applyIncomingState(initial, true);

        const connectWs = () => {
          if (closed) return;
          const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
          const roomSocket = new WebSocket(`${scheme}//${window.location.host}/ws/room/${initial.roomId}?updates=1`);
          socket = roomSocket;
          let socketState: PublicGameState | null = null;

          roomSocket.onopen = () => {
            if (closed) return;
            setConnected(true);
            setErrorMsg("");
            retryDelay = 500;
            const sendPing = () => {
              if (socket?.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: "ping", ts: performance.now() }));
              }
            };
            sendPing();
            clearInterval(pingTimer);
            pingTimer = window.setInterval(sendPing, 5000);
          };

          roomSocket.onmessage = (ev) => {
            if (closed) return;
            try {
              const payload = JSON.parse(ev.data) as {
                type?: string;
                state?: PublicGameState;
                update?: RoomUpdate;
                error?: string;
                ts?: number;
              };
              if (payload.type === "pong" && typeof payload.ts === "number") {
                setPingMs(Math.max(1, Math.round(performance.now() - payload.ts)));
                return;
              }
              if (payload.error) {
                setErrorMsg(payload.error);
                return;
              }
              if (payload.state) socketState = payload.state;
              else if (payload.update) {
                socketState = applyRoomUpdate(socketState, payload.update);
                if (!socketState) {
                  roomSocket.close(4000, "state resync");
                  return;
                }
              }
              if (socketState && (payload.state || payload.update)) applyIncomingState(socketState, !!payload.state);
            } catch {
              roomSocket.close(4000, "invalid frame");
            }
          };

          roomSocket.onclose = (ev) => {
            if (closed) return;
            clearInterval(pingTimer);
            setConnected(false);
            if (ev.code !== 4403) {
              retryTimer = window.setTimeout(connectWs, retryDelay);
              retryDelay = Math.min(retryDelay * 2, 8000);
            }
          };
        };

        connectWs();
      } catch (err) {
        if (closed) return;
        setErrorMsg(err instanceof Error ? err.message : "Комната не найдена.");
        if (err instanceof TypeError) {
          retryTimer = window.setTimeout(boot, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 8000);
        }
      }
    }

    void boot();
    return () => {
      closed = true;
      director.clear();
      clearInterval(pingTimer);
      clearTimeout(retryTimer);
      socket?.close();
    };
  }, [roomName, applyIncomingState, director]);

  const sendAction = useCallback(
    async (action: GameAction) => {
      if (!state) return;
      const isBg =
        action.action === "chat" ||
        action.action === "set_timer" ||
        action.action === "set_fast_mode" ||
        action.action === "law_action";
      if (!isBg && busy) return;
      if (animation?.busy) {
        if (action.action === "law_action") director.skip();
        else if (!isBg && action.action !== "leave") return;
      }
      if (!isBg) setBusy(true);
      if (!isBg) setErrorMsg("");
      try {
        const res = await api.sendAction(
          state.roomId,
          action,
          isBg ? undefined : state.revision,
          currentState.current?.version,
        );
        const latest = currentState.current;
        if (latest?.roomId !== state.roomId) return;
        if ("state" in res) applyIncomingState(res.state);
        else if (res.update.version > latest.version) {
          const next = applyRoomUpdate(latest, res.update);
          if (next) applyIncomingState(next);
          else {
            const fresh = await api.getRoomState(state.roomId);
            if (currentState.current?.roomId === state.roomId) applyIncomingState(fresh.state, true);
          }
        }
        if (action.action === "leave") onNavigateLobby();
      } catch (err) {
        if (currentState.current?.roomId !== state.roomId) return;
        setErrorMsg(err instanceof Error ? err.message : "Ошибка действия.");
        try {
          const fresh = await api.getRoomState(state.roomId);
          if (currentState.current?.roomId === state.roomId) applyIncomingState(fresh.state, true);
        } catch {
          // ignore
        }
      } finally {
        if (!isBg) setBusy(false);
      }
    },
    [state, animation?.busy, busy, applyIncomingState, onNavigateLobby, director],
  );

  const sendLawAction = useCallback(
    async (lawId: string, name: string, payload: Record<string, unknown> = {}) => {
      await sendAction({ action: "law_action", lawId, name, payload });
    },
    [sendAction],
  );

  async function submitLaw(request: Promise<{ state: PublicGameState }>) {
    setErrorMsg("");
    try {
      const result = await request;
      if (result.state.roomId !== currentState.current?.roomId) return false;
      applyIncomingState(result.state);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Ошибка обработки закона.");
      return false;
    }
  }

  const handleRematch = useCallback(async () => {
    if (!state) return;
    setBusy(true);
    try {
      const res = await api.rematch(state.roomId);
      onNavigateRoom(res.room.name);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Не удалось создать реванш.");
    } finally {
      setBusy(false);
    }
  }, [state, onNavigateRoom]);

  return {
    state,
    animation,
    animate: animate && !state?.fastMode,
    skip: () => director.skip(),
    connected,
    pingMs,
    busy: busy || !!animation?.busy,
    errorMsg,
    clockOffsetSec,
    sendAction,
    sendLawAction,
    submitLaw,
    handleRematch,
  };
}
