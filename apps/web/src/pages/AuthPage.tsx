import React, { useState } from "react";
import { DiceCanvas } from "../dice/Dice";
import type { UserSummary } from "@govnopoly/shared";
import { api } from "../lib/api";

interface AuthPageProps {
  onSuccess: (user: UserSummary) => void;
}

export function AuthPage({ onSuccess }: AuthPageProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res =
        mode === "login" ? await api.login(username.trim(), password) : await api.register(username.trim(), password);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка входа.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="welcome">
      <div className="sign-in">
        <div className="welcome-art">
          <DiceCanvas skin="pearl" values={[5, 3]} />
          <h1>Govnopoly</h1>
          <p>Настольная игра с ИИ-законами</p>
        </div>

        <div className="auth-tabs">
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError("");
            }}
            aria-pressed={mode === "login"}
          >
            Вход
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError("");
            }}
            aria-pressed={mode === "register"}
          >
            Регистрация
          </button>
        </div>

        {error && <div className="alert alert--error">{error}</div>}

        <form onSubmit={handleSubmit} className="stack">
          <label className="field">
            <span>Имя игрока</span>
            <input
              type="text"
              required
              minLength={2}
              maxLength={30}
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Ваш никнейм"
              className="input"
            />
          </label>
          <label className="field">
            <span>Пароль</span>
            <input
              type="password"
              required
              minLength={4}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="input"
            />
          </label>
          <button type="submit" disabled={loading} className="btn btn--primary btn--lg btn--full mt-1">
            {loading ? "Загрузка…" : mode === "login" ? "Войти" : "Создать аккаунт"}
          </button>
        </form>
      </div>
    </div>
  );
}
