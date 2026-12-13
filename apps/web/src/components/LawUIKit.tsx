import type React from "react";
import {
  AlertTriangle,
  Award,
  Coins,
  Crown,
  Dices,
  Flame,
  Gavel,
  Heart,
  Rocket,
  Scale,
  Shield,
  Skull,
  Sparkles,
  Star,
  Swords,
  Target,
  Trophy,
  Zap,
} from "lucide-react";
import { DEFAULT_AVATAR_URL, PLAYER_COLORS, fmtMoney, type PlayerState } from "@govnopoly/shared";
import {
  Countdown,
  DuelArena,
  PopupWindow,
  SlotMachine,
  Sparkline,
  TargetOverlay,
  TickerBanner,
  Wheel,
} from "./law-templates";

export const LawIcons = {
  Sparkles,
  Flame,
  Dices,
  Crown,
  Swords,
  Zap,
  Coins,
  Shield,
  Skull,
  Trophy,
  Target,
  Gavel,
  Rocket,
  Heart,
  Star,
  Scale,
  Award,
  AlertTriangle,
};

export const LawUI = {
  Card({
    children,
    className = "",
    accent = "violet",
  }: {
    children?: React.ReactNode;
    className?: string;
    accent?: "violet" | "emerald" | "amber" | "rose" | "sky";
  }) {
    const borders: Record<string, string> = {
      violet: "border-violet-400/40 from-violet-950/80 to-slate-900/90",
      emerald: "border-emerald-400/40 from-emerald-950/80 to-slate-900/90",
      amber: "border-amber-400/40 from-amber-950/80 to-slate-900/90",
      rose: "border-rose-400/40 from-rose-950/80 to-slate-900/90",
      sky: "border-sky-400/40 from-sky-950/80 to-slate-900/90",
    };
    return (
      <div
        className={`rounded-2xl border bg-gradient-to-br p-3.5 shadow-xl backdrop-blur-md text-slate-100 ${borders[accent] ?? borders.violet} ${className}`}
      >
        {children}
      </div>
    );
  },

  Button({
    children,
    onClick,
    disabled = false,
    variant = "primary",
    size = "md",
    className = "",
  }: {
    children?: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    variant?: "primary" | "secondary" | "danger" | "gold" | "violet";
    size?: "sm" | "md" | "lg";
    className?: string;
  }) {
    const variants: Record<string, string> = {
      primary: "bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold shadow-lg shadow-emerald-500/20",
      secondary: "bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-600/60",
      danger: "bg-rose-600 hover:bg-rose-500 text-white font-bold",
      gold: "bg-gradient-to-r from-amber-400 to-yellow-300 hover:from-amber-300 hover:to-yellow-200 text-slate-950 font-extrabold shadow-lg shadow-amber-500/25",
      violet: "bg-violet-500 hover:bg-violet-400 text-white font-bold shadow-lg shadow-violet-500/25",
    };
    const sizes: Record<string, string> = {
      sm: "px-2.5 py-1 text-xs rounded-lg",
      md: "px-3.5 py-1.5 text-sm rounded-xl",
      lg: "px-5 py-2.5 text-base rounded-xl",
    };
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className={`inline-flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${variants[variant] ?? variants.primary} ${sizes[size] ?? sizes.md} ${className}`}
      >
        {children}
      </button>
    );
  },

  Badge({
    children,
    variant = "violet",
    className = "",
  }: {
    children?: React.ReactNode;
    variant?: "violet" | "emerald" | "amber" | "rose" | "sky";
    className?: string;
  }) {
    const styles: Record<string, string> = {
      violet: "bg-violet-500/20 border-violet-400/50 text-violet-200",
      emerald: "bg-emerald-500/20 border-emerald-400/50 text-emerald-200",
      amber: "bg-amber-500/20 border-amber-400/50 text-amber-200",
      rose: "bg-rose-500/20 border-rose-400/50 text-rose-200",
      sky: "bg-sky-500/20 border-sky-400/50 text-sky-200",
    };
    return (
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-semibold ${styles[variant] ?? styles.violet} ${className}`}
      >
        {children}
      </span>
    );
  },

  ProgressBar({ value, max = 100, color = "bg-emerald-400" }: { value: number; max?: number; color?: string }) {
    const pct = Math.max(0, Math.min(100, (value / Math.max(1, max)) * 100));
    return (
      <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
        <div className={`h-full transition-all duration-300 ${color}`} style={{ width: `${pct}%` }} />
      </div>
    );
  },

  Stat({ label, value }: { label: string; value: React.ReactNode }) {
    return (
      <div className="rounded-xl bg-slate-900/70 border border-slate-700/50 px-3 py-2">
        <div className="text-[11px] uppercase tracking-wider text-slate-400">{label}</div>
        <div className="text-sm font-bold text-slate-100 mt-0.5">{value}</div>
      </div>
    );
  },

  Avatar({ player, size = 28 }: { player: PlayerState; size?: number }) {
    return (
      <img
        src={player.avatar || DEFAULT_AVATAR_URL}
        alt={player.displayName}
        style={{ width: size, height: size, borderColor: PLAYER_COLORS[player.color] ?? "#fff" }}
        className="rounded-full object-cover border-2 shrink-0"
      />
    );
  },

  Money({ value, className = "" }: { value: number; className?: string }) {
    return <span className={`font-bold tabular-nums ${className}`}>{fmtMoney(value)} ₽</span>;
  },

  Wheel,
  Sparkline,
  Countdown,
  PopupWindow,
  SlotMachine,
  DuelArena,
  TickerBanner,
  TargetOverlay,
};
