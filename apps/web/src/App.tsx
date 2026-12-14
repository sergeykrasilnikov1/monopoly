import { lazy, Suspense, useEffect, useState } from "react";
import { LogOut, Scale, Wifi, WifiOff } from "lucide-react";
import { DEFAULT_AVATAR_URL, type UserSummary } from "@govnopoly/shared";
import { api } from "./lib/api";
import { AuthPage } from "./pages/AuthPage";
import { LobbyPage } from "./pages/LobbyPage";
import { ProfilePage } from "./pages/ProfilePage";
import type { RoomHeaderStatus } from "./pages/RoomPage";

const RoomPage = lazy(() => import("./pages/RoomPage").then(({ RoomPage }) => ({ default: RoomPage })));

type Route =
  | { page: "lobby" }
  | { page: "profile" }
  | { page: "room"; roomName: string };

function parseRoute(): Route {
  const path = window.location.pathname;
  if (path === "/profile") return { page: "profile" };
  const match = path.match(/^\/game\/(.+?)\/?$/);
  if (match) {
    try {
      return { page: "room", roomName: decodeURIComponent(match[1]) };
    } catch {
      return { page: "lobby" };
    }
  }
  return { page: "lobby" };
}

export function App() {
  const [user, setUser] = useState<UserSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [route, setRoute] = useState<Route>(parseRoute);
  const [roomStatus, setRoomStatus] = useState<RoomHeaderStatus | null>(null);

  useEffect(() => {
    void api
      .getMe()
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const [logoutError, setLogoutError] = useState("");

  const navigate = (next: Route) => {
    const url =
      next.page === "lobby"
        ? "/"
        : next.page === "profile"
          ? "/profile"
          : `/game/${encodeURIComponent(next.roomName)}`;
    if (window.location.pathname !== url) {
      window.history.pushState({}, "", url);
    }
    setRoute(next);
  };

  const handleLogout = async () => {
    try {
      await api.logout();
      setLogoutError("");
    } catch {
      setLogoutError("Не удалось выйти из аккаунта. Повторите попытку.");
      return;
    }
    setUser(null);
    navigate({ page: "lobby" });
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-400">
        Загрузка Govnopoly…
      </div>
    );
  }

  return (
    <div className="app-surface min-h-screen flex flex-col text-slate-100">
      <header className="app-header">
        <div className="flex items-center gap-3 min-w-0">
          <button type="button" onClick={() => navigate({ page: "lobby" })} className="brand-btn">
            <span className="brand-logo">
              <Scale className="w-4 h-4" />
            </span>
            <span>Govnopoly</span>

          </button>

          {roomStatus && (
            <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-slate-700/70 text-xs min-w-0">
              <span className="font-semibold text-slate-200 truncate max-w-[14rem]">{roomStatus.roomName}</span>
              {roomStatus.reversed && <span className="badge badge--violet">↺ Реверс</span>}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {roomStatus && (
            <div className="connection-status text-[11px] font-medium">
              {roomStatus.connected ? (
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <Wifi className="w-3.5 h-3.5" /> Онлайн{roomStatus.pingMs !== null ? ` · ${roomStatus.pingMs} мс` : ""}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-amber-300">
                  <WifiOff className="w-3.5 h-3.5" /> Переподключение…
                </span>
              )}
            </div>
          )}

          {user && (
            <nav className="row">
              <button type="button" onClick={() => navigate({ page: "profile" })} className="user-pill">
                <img
                  src={user.avatar || DEFAULT_AVATAR_URL}
                  alt=""
                  className="w-5 h-5 rounded-full object-cover"
                />
                <span className="max-w-[8rem] truncate font-semibold">{user.username}</span>
              </button>
              <button type="button" onClick={handleLogout} title="Выйти" className="btn btn--icon">
                <LogOut className="w-4 h-4" />
              </button>
            </nav>
          )}
        </div>
      </header>

      <main className="flex-1">
        {logoutError && <div role="alert" className="alert alert--error">{logoutError}</div>}
        {!user ? (
          <AuthPage onSuccess={(u) => setUser(u)} />
        ) : route.page === "profile" ? (
          <ProfilePage
            user={user}
            onUpdated={(u) => setUser(u)}
            onBack={() => navigate({ page: "lobby" })}
          />
        ) : route.page === "room" ? (
          <Suspense fallback={<p className="p-6">Загрузка комнаты…</p>}>
            <RoomPage
              key={route.roomName}
              roomName={route.roomName}
              user={user}
              onHeaderStatus={setRoomStatus}
              onNavigateLobby={() => navigate({ page: "lobby" })}
              onNavigateRoom={(name) => navigate({ page: "room", roomName: name })}
            />
          </Suspense>
        ) : (
          <LobbyPage user={user} onEnterRoom={(roomName) => navigate({ page: "room", roomName })} />
        )}
      </main>
    </div>
  );
}
