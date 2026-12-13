import React, { useEffect, useState } from "react";
import { Plus, Scale, Trophy, Users } from "lucide-react";
import { ALLOWED_TIMEOUTS, type RoomSummary, type UserSummary } from "@govnopoly/shared";
import { DiceCanvas, useDiceSkin } from "../dice/Dice";
import { api } from "../lib/api";

interface LobbyPageProps {
  user: UserSummary;
  onEnterRoom: (roomName: string) => void;
}

export function LobbyPage({ user, onEnterRoom }: LobbyPageProps) {
  const [skin] = useDiceSkin();
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [capacity, setCapacity] = useState(2);
  const [turnTimeout, setTurnTimeout] = useState(60);
  const [aiLawsEnabled, setAiLawsEnabled] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket;
    let retry: number | undefined;
    let delay = 500;
    let received = false;
    void api
      .listRooms()
      .then(({ rooms }) => {
        if (!stopped && !received) setRooms(rooms);
      })
      .catch(() => {});
    const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
    const connect = () => {
      socket = new WebSocket(`${scheme}//${window.location.host}/ws/lobby`);
      socket.onmessage = (ev) => {
        if (stopped) return;
        const msg = JSON.parse(ev.data) as { type?: string; users?: string[]; rooms?: RoomSummary[] };
        delay = 500;
        if (msg.type === "presence" && msg.users) setOnlineUsers(msg.users);
        if (msg.type === "rooms" && msg.rooms) {
          received = true;
          setRooms(msg.rooms);
        }
      };
      socket.onclose = (event) => {
        if (stopped || event.code === 4403) return;
        setOnlineUsers([]);
        retry = window.setTimeout(connect, delay);
        delay = Math.min(8000, delay * 2);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      socket.close();
    };
  }, []);

  const openRooms = rooms.filter((r) => !r.started && r.phase !== "finished");
  const activeRooms = rooms.filter((r) => r.started && r.phase !== "finished");
  const finishedRooms = rooms.filter((r) => r.phase === "finished").slice(0, 15);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const res = await api.createRoom({
        name: name.trim() || `Партия ${user.username} #${Math.floor(Math.random() * 900 + 100)}`,
        capacity,
        turnTimeout,
        aiLawsEnabled,
      });
      onEnterRoom(res.room.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка создания комнаты.");
    } finally {
      setSubmitting(false);
    }
  };

  const renderGroup = (title: string, items: RoomSummary[], emptyText: string) => (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          {title} · {items.length}
        </h2>
      </div>
      {items.length === 0 ? (
        <p className="lobby-empty">{emptyText}</p>
      ) : (
        <div className="room-grid">
          {items.map((room) => (
            <button key={room.id} type="button" onClick={() => onEnterRoom(room.name)} className="room-card">
              <div className="row row--between">
                <strong className="text-sm font-bold text-slate-100 truncate">{room.name}</strong>
                {room.aiLawsEnabled && (
                  <span className="badge badge--violet shrink-0">
                    <Scale className="w-3 h-3" /> ИИ-законы
                  </span>
                )}
              </div>
              <div className="row text-xs text-slate-400">
                <span>
                  👥 {room.players.length} / {room.capacity}
                </span>
                <span>{room.turnTimeout ? `⏱ ${room.turnTimeout}с` : "Без таймера"}</span>
              </div>
              {room.winner ? (
                <div className="text-xs text-amber-300 font-semibold inline-flex items-center gap-1">
                  <Trophy className="w-3.5 h-3.5" /> Победил {room.winner}
                </div>
              ) : (
                <div className="row row--tight">
                  {room.players.map((p) => (
                    <span key={p.id} className="badge badge--slate font-normal">
                      {p.isBot ? "🤖 " : ""}
                      {p.name}
                    </span>
                  ))}
                </div>
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="lobby max-w-5xl mx-auto px-4 py-6 space-y-6">
      <div className="lobby-hero">
        <div>
          <h1>Игровые комнаты</h1>
          <p>Вступайте в открытую партию или пригласите друзей в свою.</p>
          <button type="button" onClick={() => setCreating((v) => !v)} className="btn btn--primary btn--lg">
            <Plus className="w-4 h-4" /> Создать комнату
          </button>
        </div>
        <DiceCanvas skin={skin} values={[4, 2]} />
      </div>

      {creating && (
        <form onSubmit={handleCreate} className="card space-y-4 border-emerald-400/40">
          <h2 className="text-sm font-bold text-emerald-300">Новая комната</h2>
          {error && <div className="alert alert--error">{error}</div>}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="field">
              <span>Название</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например: Вечерняя Госдума"
                className="input"
              />
            </label>
            <label className="field">
              <span>Игроков</span>
              <select value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} className="input">
                {[2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 5 ? "игроков" : "игрока"}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Таймер хода</span>
              <select value={turnTimeout} onChange={(e) => setTurnTimeout(Number(e.target.value))} className="input">
                {ALLOWED_TIMEOUTS.map((s) => (
                  <option key={s} value={s}>
                    {s === 0 ? "Без таймера" : `${s} секунд`}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-violet-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={aiLawsEnabled}
              onChange={(e) => setAiLawsEnabled(e.target.checked)}
              className="accent-violet-400 w-4 h-4 rounded"
            />
            <Scale className="w-4 h-4 text-violet-300" />
            <span>Включить режим «ИИ-законы (Госдума)»</span>
          </label>

          <div className="row">
            <button type="submit" disabled={submitting} className="btn btn--primary">
              {submitting ? "Создаём…" : "Создать и войти"}
            </button>
            <button type="button" onClick={() => setCreating(false)} className="btn btn--secondary">
              Отмена
            </button>
          </div>
        </form>
      )}

      {/* Online Users */}
      <div className="card card--tight row text-xs">
        <span className="inline-flex items-center gap-1.5 text-emerald-300 font-semibold">
          <Users className="w-3.5 h-3.5" /> В лобби ({onlineUsers.length}):
        </span>
        {onlineUsers.length === 0 ? (
          <span className="text-slate-500">только вы</span>
        ) : (
          onlineUsers.map((u) => (
            <span key={u} className="badge badge--slate font-normal">
              {u}
            </span>
          ))
        )}
      </div>

      {renderGroup("Открытые комнаты", openRooms, "Пока нет открытых комнат — создайте первую!")}
      {renderGroup("Идут партии", activeRooms, "Сейчас нет активных партий.")}
      {finishedRooms.length > 0 && renderGroup("Завершённые партии", finishedRooms, "")}
    </div>
  );
}
