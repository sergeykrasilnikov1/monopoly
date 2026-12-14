import React, { useState } from "react";
import { DEFAULT_AVATAR_URL, type UserSummary } from "@govnopoly/shared";
import { api } from "../lib/api";

interface ProfilePageProps {
  user: UserSummary;
  onUpdated: (user: UserSummary) => void;
  onBack: () => void;
}

export function ProfilePage({ user, onUpdated, onBack }: ProfilePageProps) {
  const [fullAnimation, setFullAnimation] = useState(user.fullAnimation);
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg("");
    setError("");
    try {
      const fd = new FormData();
      fd.append("fullAnimation", String(fullAnimation));
      if (file) fd.append("avatar", file);
      const res = await api.updateProfile(fd);
      onUpdated(res.user);
      setMsg("Профиль сохранён.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сохранения.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-md mx-auto px-4 py-8">
      <form onSubmit={handleSubmit} className="card space-y-4">
        <div className="flex items-center gap-3">
          <img
            src={user.avatar || DEFAULT_AVATAR_URL}
            alt={user.username}
            className="w-14 h-14 rounded-full object-cover border-2 border-emerald-400"
          />
          <div>
            <h1 className="text-lg font-bold text-white">{user.username}</h1>
            <p className="text-xs text-slate-400">Настройки профиля</p>
          </div>
        </div>

        {msg && <div className="alert alert--success">{msg}</div>}
        {error && <div className="alert alert--error">{error}</div>}

        <label className="field">
          <span>Аватар (PNG / JPG / WEBP / GIF, до 5 МБ)</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-xs text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-slate-800 file:text-slate-200 hover:file:bg-slate-700"
          />
        </label>

        <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={fullAnimation}
            onChange={(e) => setFullAnimation(e.target.checked)}
            className="mt-0.5 accent-emerald-400 w-4 h-4 rounded"
          />
          <span>
            <strong className="text-slate-100 block">Полная анимация</strong>
            Вращение и отскок кубиков, пошаговое движение фишек.
          </span>
        </label>

        <div className="row pt-1">
          <button type="submit" disabled={saving} className="btn btn--primary">
            {saving ? "Сохраняем…" : "Сохранить"}
          </button>
          <button type="button" onClick={onBack} className="btn btn--secondary">
            ← В лобби
          </button>
        </div>
      </form>
    </div>
  );
}
