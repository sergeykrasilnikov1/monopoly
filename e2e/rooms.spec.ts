import { expect, test, type Browser, type Page } from "@playwright/test";
import type { PublicGameState } from "@govnopoly/shared";

async function post(page: Page, url: string, data: object) {
  const response = await page.request.post(url, { data });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function duel(browser: Browser, name: string) {
  const players = [await browser.newPage(), await browser.newPage()];
  const ids: number[] = [];
  let id = 0;
  for (const [i, page] of players.entries()) {
    const { user } = await post(page, "/api/auth/register", { username: name + i, password: "password123" });
    ids.push(user.id);
    if (!i) id = (await post(page, "/api/rooms", { name })).room.id;
    // Retain the real room socket so the test can simulate a transport interruption.
    await page.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          if (String(url).includes("/ws/room/")) {
            window.addEventListener("disconnect-room", () => this.close(4000, "test"), { once: true });
          }
        }
      };
    });
    await page.goto("/game/" + encodeURIComponent(name));
    await expect(page.locator(".chat-form input")).toBeEnabled();
  }
  const url = "/api/rooms/" + id;
  const read = async (): Promise<PublicGameState> => (await (await players[0].request.get(url + "/state")).json()).state;
  await expect.poll(async () => (await read()).started).toBeTruthy();
  let state = await read();
  const active = () => ids.indexOf(state.players.find((p) => p.color === state.turn)!.id);
  while (state.phase === "order") {
    state = (await post(players[active()], url + "/action", { action: "roll", revision: state.revision })).state;
  }
  const actor = players[active()];
  const other = players[1 - active()];
  await actor
    .getByRole("button", { name: /^ИИ-законы/ })
    .first()
    .click();
  return { players, actor, other, url, read };
}

test("vote, spin, reconnect and rematch", async ({ browser }) => {
  const { players, actor, other, url, read } = await duel(browser, "Дуэль");
  await actor.getByPlaceholder(/Опишите идею закона/).fill("Добавь колесо фортуны");
  const before = await read();
  await actor.getByRole("button", { name: "Предпросмотр" }).click();
  await actor.getByRole("button", { name: "Крутить!" }).click();
  await expect(actor.getByRole("button", { name: "Уже крутили" })).toBeDisabled();
  expect((await read()).revision).toEqual(before.revision);
  await actor.getByRole("button", { name: /Внести закон/ }).click();
  await other.getByRole("button", { name: "Попробовать игру" }).click();
  await other.getByRole("dialog").getByRole("button", { name: "Закрыть" }).click();
  await other.getByRole("button", { name: "За", exact: true }).click();
  await actor.getByRole("button", { name: "Крутить!" }).click();
  await expect(actor.getByRole("button", { name: "Уже крутили" })).toBeDisabled();
  await expect(other.getByRole("button", { name: "Крутить!" })).toBeEnabled();
  const reconnected = actor.waitForEvent("websocket", (ws) => ws.url().includes("/ws/room/"));
  await actor.evaluate(() => window.dispatchEvent(new Event("disconnect-room")));
  await reconnected;
  await expect(actor.locator(".chat-form input")).toBeEnabled();
  await other.locator(".chat-form input").fill("Связь восстановлена");
  await other.locator(".chat-form input").press("Enter");
  await expect(actor.getByText(/Связь восстановлена/)).toBeVisible();
  await expect(actor.getByRole("button", { name: "Уже крутили" })).toBeDisabled();
  await post(actor, url + "/action", { action: "bankrupt", revision: (await read()).revision });
  await players[0].getByRole("button", { name: "Реванш" }).click();
  await expect(players[0].getByRole("button", { name: "Добавить бота" })).toBeVisible();
  await Promise.all(players.map((p) => p.close()));
});

test("isolated preset widget synchronizes both browsers", async ({ browser }) => {
  const { players, actor, other } = await duel(browser, "Виджет");
  await actor.getByRole("button", { name: "Библиотека" }).click();
  await actor.locator(".card--sub").filter({ hasText: "Счётчик" }).getByRole("button", { name: "Предпросмотр" }).click();
  await actor.getByRole("button", { name: /Внести закон/ }).click();
  await other.getByRole("button", { name: "За", exact: true }).click();
  const frame = 'iframe[title="Счётчик"]';
  await expect(actor.locator(frame)).toHaveAttribute("sandbox", "allow-scripts");
  await actor.frameLocator(frame).getByRole("button", { name: "Счёт 0" }).click();
  await expect(other.frameLocator(frame).getByRole("button", { name: "Счёт 1" })).toBeVisible();
  await expect(other.locator(".chat-form")).toBeVisible();
  await Promise.all(players.map((p) => p.close()));
});

test("mobile editor, library ratings and revalidation", async ({ browser }) => {
  const { players, actor, other, read } = await duel(browser, "Проекты");
  await actor.setViewportSize({ width: 390, height: 844 });
  const modal = actor.getByRole("dialog");
  await modal.getByRole("button", { name: "Библиотека" }).click();
  const saved = modal.locator("article").filter({ hasText: "Счётчик" });
  await saved.getByRole("button", { name: "Оценка 4" }).click();
  await expect(saved.getByRole("button", { name: "Оценка 4" })).toHaveAttribute("aria-pressed", "true");
  await saved.getByRole("button", { name: /В избранное/ }).click();
  await expect(saved.getByText(/В избранном/)).toBeVisible();
  await modal.getByLabel("Раздел библиотеки").selectOption("favorites");
  await expect(saved).toBeVisible();
  await modal.getByRole("button", { name: "Проект", exact: true }).click();
  await modal.getByRole("button", { name: "Конструктор" }).click();
  await modal.getByLabel("Мини-игра").selectOption("quiz");
  await modal.getByLabel("Круги").fill("2");
  await modal.getByLabel("Добавить правило").selectOption("rent");
  await modal.getByRole("button", { name: "Сделать безумнее" }).click();
  await expect(modal.getByText(/Случайный бонус/).first()).toBeVisible();
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await modal.getByRole("button", { name: "Проверить проект" }).click();
  await expect(modal.getByText(/Конфликтов/)).toBeVisible();
  if (process.env.LAW_SCREENSHOT) await actor.screenshot({ path: "/tmp/law-studio.png" });
  await modal.getByRole("button", { name: /Внести закон/ }).click();
  await other.getByRole("button", { name: "За", exact: true }).click();
  await expect.poll(async () => (await read()).laws[0]?.spec?.rounds).toBe(2);
  await actor.getByRole("button", { name: "Играть", exact: true }).click();
  const [a, b] = (await read()).laws[0].storage.question as number[];
  await modal.getByRole("spinbutton").fill(String(a * b));
  await modal.getByRole("button", { name: "Ответить" }).click();
  await expect(modal.getByText(/Верно/)).toBeVisible();
  await Promise.all(players.map((p) => p.close()));
});

test("all game previews stay local", async ({ browser }) => {
  const { players, actor, read } = await duel(browser, "Галерея");
  const initial = await read();
  const modal = actor.getByRole("dialog");
  await modal.getByRole("button", { name: "Конструктор" }).click();
  const actions = {
    wheel: "Крутить!",
    slots: "Запустить",
    duel: "Вызвать на дуэль",
    scratch: "Открыть билет",
    chest: "Выбор №1",
    bomb: "Передать",
    market: "↗ Рост",
    cards: "Выбор №1",
    auction: "Ставка 100 ₽",
    dice: "Бросить против банка",
    mystery: "Выбор №1",
    quiz: "Ответить",
  };
  for (const [type, label] of Object.entries(actions)) {
    await modal.getByLabel("Мини-игра").selectOption(type);
    if (type === "quiz") await modal.locator(".law-game input").fill("63");
    if (type === "wheel" && process.env.LAW_SCREENSHOT) await actor.screenshot({ path: "/tmp/law-wheel.png" });
    await modal.getByRole("button", { name: label, exact: true }).click();
    await expect(modal.locator(".law-game output")).toContainText("₽");
  }
  expect((await read()).revision).toBe(initial.revision);
  await Promise.all(players.map((p) => p.close()));
});

test("dice skins stay local and an eight-sided throw matches the server in both motion modes", async ({ browser }) => {
  const { players, actor, other, read } = await duel(browser, "Бросок");
  const initial = await read();
  await actor.getByRole("dialog").getByRole("button", { name: "Закрыть" }).click();
  const colors = actor.getByRole("group", { name: "Оформление кубиков" });
  await expect(colors.getByRole("button")).toHaveCount(5);
  const ruby = colors.getByRole("button", { name: "Рубин" });
  await ruby.click();
  await expect(ruby).toHaveAttribute("aria-pressed", "true");
  await expect(other.getByRole("button", { name: "Жемчуг" })).toHaveAttribute("aria-pressed", "true");
  await actor.reload();
  await expect(ruby).toHaveAttribute("aria-pressed", "true");
  await expect(actor.locator(".chat-form input")).toBeEnabled();
  expect((await read()).revision).toEqual(initial.revision);
  for (const [width, height] of [
    [1280, 720],
    [390, 844],
    [360, 740],
  ]) {
    await actor.setViewportSize({ width, height });
    await expect(actor.locator(".board-tile")).toHaveCount(40);
    const box = await actor.locator(".board-frame").boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(height);
    expect(await actor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await actor
    .getByRole("button", { name: /^ИИ-законы/ })
    .first()
    .click();
  await actor.getByPlaceholder(/Опишите идею закона/).fill("На два круга бросаем два восьмигранных кубика.");
  await actor.getByRole("button", { name: "Предпросмотр" }).click();
  await actor.getByRole("button", { name: /Внести закон/ }).click();
  await other.getByRole("button", { name: "За", exact: true }).click();
  await expect.poll(async () => (await read()).rules.diceSides).toBe(8);
  await other.emulateMedia({ reducedMotion: "reduce" });
  await actor.getByRole("button", { name: "Бросить кубики", exact: true }).click();
  await expect(actor.locator(".dice-stage")).toHaveAttribute("data-moving", "true");
  await expect(actor.locator(".roll-total")).toBeEmpty();
  const skip = actor.getByRole("button", { name: "Пропустить анимацию" });
  await expect(skip).toBeVisible();
  await expect(other.locator(".dice-stage")).toHaveAttribute("data-moving", "false");
  const rolled = await read();
  const dice = rolled.dice!;
  expect(rolled.events?.find(event => event.type === "DICE_ROLLED")).toMatchObject({ dice });
  await skip.click();
  await expect(skip).toHaveCount(0);
  const total = dice.join(" + ") + " = " + dice.reduce((a, b) => a + b, 0);
  for (const page of players) {
    await expect(page.locator(".roll-total")).toContainText(total);
    await expect(page.locator(".dice-stage")).toHaveAttribute("data-moving", "false");
  }
  await Promise.all(players.map((p) => p.close()));
});
