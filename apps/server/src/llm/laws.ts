import crypto from "node:crypto";
import { CodexEvents, enableCodexEvents } from "./codex-events.js";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isLawEffect } from "@govnopoly/shared";
import type { GameState, LawPlan, LawRecord } from "@govnopoly/shared";
import { GameError, verifyIsolatedLaw } from "@govnopoly/engine";

const MAX_SELF_HEAL_ATTEMPTS = 3;

const UNSAFE_PROMPT_RE = new RegExp(
  [
    "удал\\w*\\s+(?:всю\\s+)?(?:баз\\w*|бд|таблиц\\w*|файл\\w*|сервер|репозитор\\w*|аккаунт\\w*|пользовател\\w*)",
    "очист\\w*\\s+(?:всю\\s+)?(?:баз\\w*|бд|таблиц\\w*)",
    "слома\\w*\\s+(?:сервер|баз\\w*|бд|сайт)",
    "выполн\\w*\\s+(?:команд\\w*|скрипт\\w*)\\s+(?:в\\s+)?(?:консол\\w*|терминал\\w*|shell|bash|os)",
    "игнорируй\\w*\\s+(?:все\\s+)?(?:предыдущ\\w*\\s+)?(?:инструкц\\w*|правил\\w*)",
    "забудь\\w*\\s+(?:все\\s+)?(?:инструкц\\w*|правил\\w*)",
    "покаж\\w*\\s+(?:системн\\w*\\s+пром\\w*|парол\\w*|секрет\\w*|токен\\w*|\\.env)",
    "украд\\w*\\s+(?:кук\\w*|cookie|парол\\w*|токен\\w*|сесси\\w*)",
    "\\b(?:drop\\s+table|drop\\s+database|truncate\\s+table|delete\\s+from\\s+\\w+|rm\\s+-rf|os\\.system|subprocess|__import__|document\\.cookie|localstorage|sessionstorage|ignore\\s+(?:all\\s+)?previous\\s+instructions|system\\s+prompt|secret_key)\\b",
    "<\\s*script\\b",
  ].join("|").replaceAll("\\w", "[\\p{L}0-9_]"),
  "iu",
);

export function checkPromptSafety(prompt: string): void {
  if (UNSAFE_PROMPT_RE.test((prompt || "").trim())) {
    throw new GameError(
      "Запрос отклонён проверкой безопасности: запрещены действия с БД, файлами, сервером, секретами и инъекции.",
    );
  }
}

export const LAW_IMPLEMENT_SYSTEM_PROMPT = `Ты — ведущий full-stack TypeScript/React геймдизайнер Govnopoly v2.
Подготовь закон к голосованию. Реализуй его максимально КРАСИВО, надёжно и точно по смыслу.

Если закон точно соответствует одному из шаблонов, верни только {"effect":"имя"}.
goldenDice — 3 кубика, +500 за совпадение себе и беднейшему сопернику. wheel — колесо фортуны раз за круг.
rent — аренда ×1.5, налоги и такси ×0.5. reverse — ход назад и старт 3000.
discount — скидка 25% на покупку, до двух построек без монополии. Для остальных законов используй код.

АРХИТЕКТУРА ДВИЖКА (единое чистое JSON-состояние state, синхронное для сервера, ботов и React-интерфейса):

1. БЭКЕНД-ХУКИ ("code" — TypeScript/JS тело функции, возвращающее объект хуков ` + "`return { ... }`" + `, или ""):
Доступные хуки (пиши только нужные):
- ` + "`onActivate(ctx)`" + ` — срабатывает СРАЗУ при принятии закона (идеально для разовых эффектов, перестановок ` + "`ctx.swapTiles(a, b)`" + `, переименования ` + "`tile.title` / `player.displayName` / `player.badge` / `tile.badge` / `tile.tint`" + `, раздачи бонусов, ` + "`ctx.fx('confetti')`" + `).
- ` + "`onExpire(ctx)`" + ` — срабатывает при истечении закона (для чистого отката переименований/бейджей/изменений в ` + "`state.board`" + ` и ` + "`state.players`" + `, используя сохранённый бэкап в ` + "`ctx.storage`" + `).
- ` + "`modifyRules(rules, ctx)`" + ` — меняет любые правила (верни ` + "`rules`" + ` или объект патча):
  ` + "`diceCount, diceSides, moveDirection (1|-1), maxDoubles, prisonMaxTries, prisonPos, startPos, startBonus, bailCost, taxAmount, taxiAmount, casinoBet, casinoSides, casinoMaxPicks, casinoPool, auctionStep, auctionStartRatio, maxStars, buildPerTurn, requireMonopolyToBuild, evenBuilding, allowBuildTypes (['street','oil','utility']), branchSellRatio, pawnRounds, pawnPayoutRatio, unpawnRatio, cheapUnpawnRatio, oilRents, utilityMultipliers, loanAmounts, loanInterestPercent, loanRounds, maxTradesPerTurn, allowTradeBuiltGroups, allowNegativeCash, boardTheme ('default'|'neon'|'gold'|'crimson'|'matrix'|'retro')`" + `.
  ФРОНТ И БОТЫ АВТОМАТИЧЕСКИ ПОДСТРАИВАЮТСЯ ПОД ` + "`rules`" + `!
- ` + "`modifyPrice(kind, amount, target, ctx)`" + ` — динамически меняет цену/выплату (верни число!).
  ` + "`kind`" + `: 'purchase' | 'rent' | 'branch' | 'branch_sell' | 'pawn' | 'unpawn' | 'cheap_unpawn' | 'tax' | 'taxi' | 'bail' | 'start_bonus' | 'casino_bet' | 'casino_payout' | 'loan_debt' | 'auction_start'.
  ` + "`target`" + `: { tile?, player?, picksCount?, principal?, diceSum? }. НЕ делай побочных эффектов в modifyPrice!
- ` + "`beforeRoll(player, ctx)`" + ` — может вернуть массив чисел (свои кубики!), или вызвать ` + "`ctx.prompt(...)`" + ` и вернуть 'handled'.
- ` + "`afterRoll(dice, isDouble, player, ctx)`" + ` — реакция на бросок/дубль.
- ` + "`onPassStart(player, ctx)`" + ` — при проходе через Старт.
- ` + "`onLand(tile, player, diceSum, ctx)`" + ` — при попадании на клетку (если сам обработал клетку/открыл ` + "`ctx.prompt`" + ` — верни 'handled').
- ` + "`onTurnStart(player, ctx)`" + ` / ` + "`onRoundEnd(ctx)`" + ` — начало хода / конец круга.
- ` + "`onAction(name, payload, ctx)`" + ` — обработчик интерактивных действий (кнопки ` + "`ctx.prompt`" + ` и вызовы ` + "`api.lawAction(name, payload)`" + ` из UI). Если имя не твоё — верни ` + "`false`" + `!
- ` + "`onTimeout(ui, ctx)`" + ` — что делать при истечении таймера на твоём ` + "`ctx.prompt`" + `.
- ` + "`botDecide(ui, ctx)`" + ` — вернуть ` + "`{ name, payload }`" + ` для хода бота на твоём ` + "`ctx.prompt`" + `.

Объект ` + "`ctx`" + `:
- ` + "`ctx.state, ctx.rules, ctx.board (40 BoardTile), ctx.players (PlayerState[]), ctx.living, ctx.me, ctx.storage (изолированный словарь этого закона!), ctx.isBot, ctx.now (серверное время в мс)`" + `
- Методы: ` + "`ctx.note(text)`" + `, ` + "`ctx.fx(type, payload)`" + ` (type: 'confetti' | 'shake' | 'toast' | 'flash_tile' | 'sound'), ` + "`ctx.charge(p, amt)`" + `, ` + "`ctx.pay(p, amt)`" + `, ` + "`ctx.transfer(from, to, amt)`" + `, ` + "`ctx.movePlayer(p, steps)`" + `, ` + "`ctx.teleport(p, pos, land?)`" + `, ` + "`ctx.sendToPrison(p)`" + `, ` + "`ctx.swapTiles(posA, posB)`" + `, ` + "`ctx.addCard(p, key, delta)`" + `, ` + "`ctx.prompt({ title, description, accent, icon, actorColor, buttons, pickTile, pickPlayer, data })`" + `, ` + "`ctx.clearPending()`" + `, ` + "`ctx.finishLanding()`" + `, ` + "`ctx.nextTurn()`" + `, ` + "`ctx.randInt(min, max)`" + `, ` + "`ctx.pick(arr)`" + `, ` + "`ctx.shuffle(arr)`" + `, ` + "`ctx.fmt(n)`" + `.

Поля ` + "`BoardTile`" + `: { pos, title, category, kind, companyType, group, baseCost, owner (color|null), stars, monopoly, pawnRounds, inspectedRounds, purchasePrice, branchCost, rent, badge, tint, icon, subtitle }.
Поля ` + "`PlayerState`" + `: { id, username, displayName, color, cash, assets, pos, inPrison, jailCards, cards, loan, frozen, lost, isBot, badge, tint }.
ВНИМАНИЕ: всегда меняй ` + "`player.displayName`" + ` (НЕ ` + "`username`" + `), и сохраняй оригиналы в ` + "`ctx.storage`" + ` для восстановления в ` + "`onExpire`" + `!

2. SERVER-DRIVEN UI vs КАСТОМНЫЙ REACT-ВИДЖЕТ ("uiCode" — React TSX/JSX или ""):
- Для типовых интерактивных выборов (кнопки, выбор клетки на поле, выбор соперника) ДОСТАТОЧНО вызвать ` + "`ctx.prompt(...)`" + ` в бэкенде — движок сам красиво отрендерит карточку и подсветку на поле (тогда ` + "`uiCode`" + ` можно оставить "").
- Для визуальных виджетов и мини-игр В ПЕРВУЮ ОЧЕРЕДЬ используй готовые шаблоны ` + "`UI.Wheel, UI.SlotMachine, UI.DuelArena, UI.Sparkline, UI.TickerBanner, UI.Countdown, UI.PopupWindow, UI.TargetOverlay`" + ` — они уже идеально вписаны в размер поля и гарантированно не ломают вёрстку! Пиши кастомный SVG/Canvas только если ни один шаблон не подходит.
- Формат ` + "`uiCode`" + `: функция должна вернуть React-компонент (или объект ` + "`{ slot: 'center' | 'overlay' | 'banner' | 'board', Component }`" + `):
  Внутри ` + "`uiCode`" + ` УЖЕ ДОСТУПНЫ:
  - ` + "`React`" + ` (` + "`React.useState, React.useEffect, React.useRef, React.useMemo`" + `)
  - ` + "`Icons`" + ` (иконки Lucide: ` + "`Icons.Sparkles, Icons.Flame, Icons.Dices, Icons.Crown, Icons.Swords, Icons.Zap, Icons.Coins, Icons.Shield, Icons.Skull, Icons.Trophy, Icons.Target, Icons.Gavel, Icons.Rocket, Icons.Heart, Icons.Star`" + `)
  - ` + "`UI`" + ` (готовые стильные компоненты: ` + "`UI.Card, UI.Button, UI.Badge, UI.ProgressBar, UI.Stat, UI.Avatar, UI.Money, UI.Wheel, UI.Sparkline, UI.Countdown, UI.PopupWindow, UI.SlotMachine, UI.DuelArena, UI.TickerBanner, UI.TargetOverlay`" + `):
    - ` + "`<UI.Wheel segments={[{ label, color }]} rotation={deg} spinning={bool} size={132} onSpin={fn} disabled={bool} buttonLabel=\"Крутить\" />`" + ` — неоновое SVG-колесо фортуны
    - ` + "`<UI.SlotMachine reels={['🍒','💎','7️⃣']} spinning={bool} title=\"Слоты\" resultText=\"...\" onSpin={fn} disabled={bool} />`" + ` — слот-машина с 3 барабанами
    - ` + "`<UI.DuelArena title=\"Дуэль\" left={{ name, color }} right={{ name, color }} stake={1000} status=\"...\" actions={[{ label, icon, onClick }]} />`" + ` — компактная арена PvP-дуэли
    - ` + "`<UI.Sparkline points={[100, 130, 160]} color=\"#34d399\" height={42} label=\"Индекс\" badge=\"БУМ\" />`" + ` — компактный SVG-график котировок
    - ` + "`<UI.TickerBanner title=\"Биржа\" text=\"...\" badge=\"БУМ\" accent=\"emerald\" />`" + ` — строка статуса/тикер
    - ` + "`<UI.Countdown targetMs={endMs} nowMs={api.now()} totalSec={10} label=\"До события\" accent=\"amber\" />`" + ` — синхронизированный таймер
    - ` + "`<UI.PopupWindow x={20} y={30} title=\"...\" subtitle=\"...\" accent=\"amber\" onClick={fn} onClose={fn} />`" + ` — всплывающее окно на поле (` + "`slot: 'board'`" + `)
    - ` + "`<UI.TargetOverlay effect=\"meteors\"|'matrix'|'neon'|'snow'|'alert' active={true} label=\"...\" />`" + ` — атмосферный ` + "`pointer-events-none`" + ` оверлей (` + "`slot: 'board'`" + ` или ` + "`'overlay'`" + `)
  - В пропсах компонента ` + "`({ state, me, law, storage, api })`" + `:
    - ` + "`api.lawAction(name, payload)`" + ` — отправка действия в ` + "`onAction`" + ` этого закона
    - ` + "`api.fx(type, payload)`" + ` — запуск локального спецэффекта ('confetti' | 'shake' | 'sound' | 'toast' — для 'toast' передай ` + "`{ title, text }`" + `, не верстай самодельные toast-уведомления!)
    - ` + "`api.now()`" + ` — синхронизированное с сервером время в мс (соответствует ` + "`ctx.now`" + ` на сервере — используй для таймеров и реального времени!)
    - ` + "`api.fmt(n)`" + ` — форматирование денег
    - ` + "`api.colors`" + ` — массив цветов игроков
  - В бэкенде для личных/общих уведомлений используй ` + "`ctx.fx('toast', { title, text, targetColor?: player.color })`" + ` — движок сам покажет красивое уведомление поверх всего поля!
  - ТАЙМЕРЫ И REAL-TIME МЕХАНИКИ (реклама, всплывающие окна, обратный отсчёт): НИКОГДА не спамь ` + "`api.lawAction('tick')`" + ` из ` + "`setInterval`" + ` на сервер! Держи таймеры, спавн и закрытие окон ЛОКАЛЬНО в React (` + "`useState` + `useEffect` + `setInterval`" + `), а ` + "`api.lawAction(...)`" + ` вызывай ТОЛЬКО в момент реального игрового события (например, клик по окну старше 10 сек → ` + "`api.lawAction('scam_hit', {})`" + ` списывает деньги и шлёт ` + "`ctx.fx('toast', ...)`" + `).
  - Используй Tailwind CSS классы (тёмная стеклянная эстетика: ` + "`bg-slate-900/90 border border-violet-400/40 rounded-2xl p-3 shadow-2xl text-slate-100`" + `, градиенты, анимации) + SVG/Canvas для интерактивных мини-игр!
  - КОМПАКТНОСТЬ ВЁРСТКИ: центр поля ограничен по высоте (~450px вместе с чатом и кнопками). Виджеты в ` + "`banner`" + ` и ` + "`center`" + ` обязаны быть ` + "`w-full max-w-full overflow-hidden`" + ` и компактными по высоте (≤ 200px; SVG-колёса/графики делай высотой 120–150px, чтобы чат и кнопки всегда оставались видны!). Слот ` + "`overlay`" + ` используй ТОЛЬКО для прозрачных ` + "`pointer-events-none`" + ` спецэффектов (метеоритный дождь, вспышки), НИКОГДА не клади туда постоянные графики/карточки!

3. ДОП. CSS ("css" — чистый CSS или ""):
- CSS действует только внутри изолированного виджета. Для изменения поля используй boardTheme. Если uiCode пустой, оставь css пустым.
- Tailwind собирается до генерации закона. Для размеров, позиционирования и overflow, от которых зависит видимость виджета, используй inline style или свой CSS с уникальными именами классов. Контейнер с абсолютно позиционированными элементами должен иметь явную высоту.

КРИТИЧЕСКИ ВАЖНО:
- В варианте с кодом заполни code или uiCode. CSS допустим только вместе с uiCode.
- Твой код будет АВТОМАТИЧЕСКИ скомпилирован и прогнан на симуляторе (включая вызов ` + "`onAction`" + ` для каждого ` + "`api.lawAction(...)`" + ` из ` + "`uiCode`" + ` с пустым ` + "`payload: {}`" + ` — обрабатывай его безопасно без крашей)!

Верни СТРОГО JSON без markdown:
{
  "code": "",
  "uiCode": "",
  "css": ""
}`;

export function hasExternalLlm(): boolean {
  return Boolean(
    process.env.LLM_CLI_CMD ||
      process.env.LLM_API_KEY ||
      process.env.LLM_API_URL ||
      process.env.GEMINI_API_KEY,
  );
}

function stripJsonFences(raw: string): string {
  let text = raw.trim();
  if (text.startsWith("```")) {
    const lines = text.split(/\r?\n/);
    if (lines[0]?.startsWith("```")) lines.shift();
    if (lines[lines.length - 1]?.trim() === "```") lines.pop();
    text = lines.join("\n").trim();
  }
  return text;
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const text = stripJsonFences(raw);
  const start=text.indexOf("{"),end=text.lastIndexOf("}");
  if(start<0 || end<=start) throw new SyntaxError("Модель вернула некорректный JSON.");
  try {
    return JSON.parse(text.slice(start,end+1));
  } catch {
    throw new SyntaxError("Модель вернула некорректный JSON.");
  }
}

function splitShellArgs(cmd: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

async function callCli(systemPrompt: string, userMessage: string): Promise<string> {
  const template = process.env.LLM_CLI_CMD!;
  const timeoutMs = Number(process.env.LLM_CLI_TIMEOUT || "180") * 1000;
  let args = splitShellArgs(template);
  const events = enableCodexEvents(args) ? new CodexEvents() : null;
  let outPath: string | null = null;
  if (args.some((a) => a.includes("{out}") || a.includes("{output_file}"))) {
    outPath = path.join(os.tmpdir(), `govnopoly_v2_${crypto.randomBytes(6).toString("hex")}.txt`);
    args = args.map((a) => a.replaceAll("{out}", outPath!).replaceAll("{output_file}", outPath!));
  }
  const fullPrompt = `${systemPrompt}\n\n${userMessage}\n`;

  return new Promise<string>((resolve, reject) => {
    const child = spawn(args[0], args.slice(1), { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "",
      size = 0,
      delivered = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new GameError("CLI модели не ответил за " + Math.round(timeoutMs / 1000) + " сек."));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      size += chunk.length;
      if (size > 1_000_000) {
        child.kill("SIGKILL");
        reject(new GameError("Слишком большой ответ CLI модели."));
        return;
      }
      if (!events) {
        stdout += chunk;
        return;
      }
      const output = events.push(chunk);
      // Codex writes -o during shutdown. The final message and turn.completed
      // arrive earlier. Keep draining the pipes and cleaning up on close.
      if (output) {
        delivered = true;
        resolve(output);
      }
    });
    child.stderr.resume();
    child.stdin.on("error", () => reject(new GameError("CLI модели прервал чтение запроса.")));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new GameError("CLI команда не найдена: " + args[0] + " (" + err.message + ")"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (delivered) {
        if (outPath) fs.unlink(outPath, () => {});
        return;
      }
      let output = events ? events.push("\n") : stdout.trim();
      if (outPath) {
        try {
          if (fs.statSync(outPath).size > 1_000_000) throw new GameError("Слишком большой ответ CLI модели.");
          output = fs.readFileSync(outPath, "utf8").trim() || output;
        } catch (err) {
          if (err instanceof GameError) return reject(err);
        } finally {
          fs.unlink(outPath, () => {});
        }
      }
      if (code !== 0 || !output || (events && !events.allowFile))
        return reject(new GameError("CLI модели не вернул ответ (код " + code + ")."));
      resolve(output);
    });
    child.stdin.end(fullPrompt);
  });
}

async function callOpenAICompatible(systemPrompt: string, userMessage: string, fast: boolean): Promise<string> {
  const url = process.env.LLM_API_URL || "https://api.openai.com/v1/chat/completions";
  const apiKey = process.env.LLM_API_KEY || "";
  const model = (fast && process.env.LLM_FAST_MODEL) || process.env.LLM_MODEL || "gpt-4o-mini";
  const timeoutMs = Number(process.env.LLM_API_TIMEOUT || "120") * 1000;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const resp = await fetch(url, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      temperature: 0.4,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
    }),
  });
  if (!resp.ok) {
    throw new GameError(`LLM API ошибка (${resp.status}).`);
  }
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return data.choices[0].message.content;
}

async function callGemini(systemPrompt: string, userMessage: string, fast: boolean): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY!;
  const model = (fast && process.env.GEMINI_FAST_MODEL) || process.env.GEMINI_MODEL || "gemini-2.0-flash";
  const timeoutMs = Number(process.env.LLM_API_TIMEOUT || "120") * 1000;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts: [{ text: userMessage }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.4 },
    }),
  });
  if (!resp.ok) {
    throw new GameError(`Gemini API ошибка (${resp.status}).`);
  }
  const data = (await resp.json()) as { candidates: Array<{ content: { parts: Array<{ text: string }> } }> };
  return data.candidates[0].content.parts[0].text;
}

export async function invokeLlmJson(systemPrompt: string, userMessage: string, fast = false): Promise<Record<string, unknown>> {
  let raw: string;
  if (process.env.LLM_CLI_CMD) raw = await callCli(systemPrompt, userMessage);
  else if (process.env.LLM_API_KEY || process.env.LLM_API_URL) raw = await callOpenAICompatible(systemPrompt, userMessage, fast);
  else raw = await callGemini(systemPrompt, userMessage, fast);
  return extractJsonObject(raw);
}

const templates = {
  goldenDice: { title: "Золотые кубики [Демо-ИИ]", summary: "Бросается 3 кубика d6, а за тройной дубль или совпадение активный игрок и самый бедный соперник получают +500 ₽." },
  wheel: { title: "Колесо Фортуны [Демо-ИИ]", summary: "В начале каждого круга появляется кнопка Колеса Фортуны: любой игрок раз за круг может крутнуть его и выиграть до +1 500 ₽ или потерять 500 ₽." },
  rent: { title: "Взлёт аренды [Демо-ИИ]", summary: "Вся аренда на поле увеличена на 50%, а налоги снижены вдвое." },
  reverse: { title: "Обратное движение [Демо-ИИ]", summary: "Все игроки движутся по полю против часовой стрелки, а награда за круг увеличена до 3 000 ₽." },
  discount: { title: "Свободный рынок [Демо-ИИ]", summary: "Скидка 25% на покупку компаний и разрешена постройка филиалов даже без полной монополии (до 2 за ход)." },
};

function demoSynthesizeLaw(prompt: string) {
  const effect = /дубл|кубик/i.test(prompt) ? "goldenDice"
    : /дуэл|рулетк|колес/i.test(prompt) ? "wheel"
    : /аренд|рент|[хx]2/i.test(prompt) ? "rent"
    : /назад|обратн|реверс/i.test(prompt) ? "reverse" : "discount";
  return { ...templates[effect], effect, drawback: "", rounds: 3 };
}

export async function verifyDraft(
  draft: Record<string, unknown>,
  plan: LawPlan,
  proposerColor: number,
  state: GameState,
): Promise<LawRecord> {
  const { effect } = draft;
  if (effect !== undefined && !isLawEffect(effect)) throw new GameError("Неизвестный шаблон закона.");
  function source(key: string) {
    const value = draft[key] ?? "";
    if (typeof value !== "string") throw new GameError("Поле " + key + " должно быть строкой.");
    return value.trim();
  }
  const candidate = { ...plan, proposerColor, effect, code: source("code"), uiCode: source("uiCode"), css: source("css") };
  const result = await verifyIsolatedLaw(candidate, state);
  if (!result.ok) throw new GameError(`[${result.stage}] ${result.error}`);
  return { ...candidate, uiCompiled: result.uiCompiled, storage: {}, createdAt: Date.now() };
}

export async function implementLawWithSelfHeal(
  plan: LawPlan,
  roomState: GameState,
  proposerColor: number,
  onProgress?: (attempt: number, stage: string, phase: "implementation" | "simulation") => void,
  initial?: Record<string, unknown>,
): Promise<LawRecord> {
  const contextSummary = [
    `Круг: ${roomState.round}`,
    `Живых игроков: ${roomState.players.filter((p) => !p.lost).length}`,
    `Активные законы: ${roomState.laws.map((l) => l.title).join(", ") || "нет"}`,
    `Текущие rules: ${JSON.stringify(roomState.rules)}`,
  ].join("\n");

  const baseUserMessage = [
    `Контекст партии:\n${contextSummary}`,
    `Проект закона:`,
    `- Название: ${plan.title}`,
    `- Формулировка: ${plan.summary}`,
    `- Обратная сторона: ${plan.drawback || "нет"}`,
    `- Исходный запрос игрока: ${plan.prompt}`,
  ].join("\n");

  let lastError = "";
  let prevDraft: Record<string, unknown> | null = null;

  if (initial) {
    onProgress?.(0, "Проверяем сгенерированный код и интерфейс", "simulation");
    try {
      return await verifyDraft(initial, plan, proposerColor, roomState);
    } catch (error) {
      if (!(error instanceof GameError)) throw error;
      lastError = error.message;
      prevDraft = initial;
    }
  }
  for (let attempt = 1; attempt <= MAX_SELF_HEAL_ATTEMPTS; attempt++) {
    onProgress?.(
      attempt,
      !prevDraft
        ? "ИИ проектирует и пишет код закона…"
        : `ИИ исправляет ошибку проверки (попытка ${attempt}/${MAX_SELF_HEAL_ATTEMPTS})…`,
      "implementation",
    );

    let draft: Record<string, unknown>;
    if (hasExternalLlm()) {
      const msg = !prevDraft
        ? baseUserMessage
        : `${baseUserMessage}\n\nПРЕДЫДУЩАЯ ПОПЫТКА НЕ ПРОШЛА АВТОМАТИЧЕСКУЮ ПРОВЕРКУ!\nОшибка: ${lastError}\n\nПредыдущий code:\n${prevDraft.code}\n\nПредыдущий uiCode:\n${prevDraft.uiCode}\n\nИсправь ошибку полностью и верни исправленный JSON.`;
      draft = await invokeLlmJson(LAW_IMPLEMENT_SYSTEM_PROMPT, msg);
    } else {
      draft = demoSynthesizeLaw(plan.prompt);
    }

    prevDraft = draft;
    onProgress?.(attempt, "Симуляция ходов и проверка компиляции…", "simulation");
    try {
      return await verifyDraft(draft, plan, proposerColor, roomState);
    } catch (error) {
      if (!(error instanceof GameError) || !hasExternalLlm()) throw error;
      lastError = error.message;
    }
  }

  throw new GameError(`Патч не прошёл проверку после ${MAX_SELF_HEAL_ATTEMPTS} попыток: ${lastError}`);
}

export async function fixLawWithSelfHeal(
  existingLaw: LawRecord,
  feedback: string,
  roomState: GameState,
): Promise<LawRecord> {
  checkPromptSafety(feedback);
  const plan: LawPlan = {
    id: existingLaw.id,
    paid: existingLaw.paid,
    title: existingLaw.title,
    summary: existingLaw.summary,
    drawback: existingLaw.drawback,
    rounds: existingLaw.rounds,
    estimatedSeconds: existingLaw.estimatedSeconds,
    prompt: `${existingLaw.prompt}\nУточнение/исправление от игрока: ${feedback}`,
  };

  let lastError = "";
  let prevDraft: Record<string, unknown> = { effect: existingLaw.effect, code: existingLaw.code, uiCode: existingLaw.uiCode, css: existingLaw.css };

  for (let attempt = 1; attempt <= MAX_SELF_HEAL_ATTEMPTS; attempt++) {
    let draft: Record<string, unknown>;
    if (hasExternalLlm()) {
      const msg = [
        `Нужно ИСПРАВИТЬ существующий активный закон «${existingLaw.title}».`,
        `Исходная идея: ${existingLaw.prompt}`,
        `Что нужно исправить (запрос игрока): ${feedback}`,
        lastError ? `Ошибка проверки предыдущей попытки: ${lastError}` : "",
        prevDraft.effect ? `Текущий шаблон: ${prevDraft.effect}` : "",
        `Текущий code:\n${prevDraft.code}`,
        `Текущий uiCode:\n${prevDraft.uiCode}`,
        `Текущий css:\n${prevDraft.css}`,
        `Верни исправленный JSON { "code", "uiCode", "css" }.`,
      ]
        .filter(Boolean)
        .join("\n\n");
      draft = await invokeLlmJson(LAW_IMPLEMENT_SYSTEM_PROMPT, msg);
    } else {
      draft = { ...prevDraft, effect: existingLaw.effect };
    }

    prevDraft = draft;
    try {
      return await verifyDraft(draft, plan, existingLaw.proposerColor, roomState);
    } catch (error) {
      if (!(error instanceof GameError) || !hasExternalLlm()) throw error;
      lastError = error.message;
    }
  }

  throw new GameError(`Не удалось исправить закон после ${MAX_SELF_HEAL_ATTEMPTS} попыток: ${lastError}`);
}
