import type { MiniGame } from "./catalog.js";

// Pure draw shared by the preview and the server. Payments and transfers stay authoritative.
export function draw(
  game: MiniGame,
  choice: unknown,
  question: number[] | undefined,
  rand: (min: number, max: number) => number,
) {
  let index = 0,
    text = "Результат";
  let dice: number[] | undefined;
  let change = 0;
  let tie = false;
  switch (game.type) {
    case "dice":
    case "duel":
      dice = [rand(1, 6), rand(1, 6)];
      index = dice[0] < dice[1] ? 1 : 0;
      tie = dice[0] === dice[1];
      text = dice.join(" : ") + (tie ? " · ничья" : "");
      break;
    case "market": {
      const trend = rand(0, 1) ? 1 : -1;
      change = trend * rand(2, 14);
      index = choice === trend ? 0 : 1;
      text = trend > 0 ? "Курс вырос" : "Курс упал";
      break;
    }
    case "quiz":
      index = question && choice === question[0] * question[1] ? 0 : 1;
      text = index === 0 ? "Верно" : "Ошибка";
      break;
    case "slots":
      dice = Array.from({ length: 3 }, () => rand(0, 3));
      index = new Set(dice).size - 1;
      text = ["Джекпот", "Пара", "Промах"][index];
      break;
    default:
      index = rand(0, game.rewards.length - 1);
      if (typeof choice === "number") text = "Выбор №" + (choice + 1);
  }
  return { index, text, change, dice, amount: tie ? 0 : game.rewards[index] };
}
