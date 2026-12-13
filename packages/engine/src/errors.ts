import { randomUnit } from "./context.js";
export class GameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GameError";
  }
}

export function requireCond(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new GameError(message);
  }
}

export function assertInt(value: unknown, maximum = 1_000_000_000): number {
  requireCond(
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= maximum,
    "Введите допустимое целое число.",
  );
  return value;
}

export interface Rng {
  randInt(min: number, max: number): number;
  random(): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
}

export const defaultRng: Rng = {
  randInt(min: number, max: number): number {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    return Math.floor(randomUnit() * (hi - lo + 1)) + lo;
  },
  random(): number {
    return randomUnit();
  },
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(randomUnit() * items.length)];
  },
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(randomUnit() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  },
};
