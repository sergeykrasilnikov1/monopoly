import { createHash } from "node:crypto";
import type { GameState, LawRecord } from "@govnopoly/shared";
import type { AppDatabase } from "../db.js";
import { invokeLlmJson } from "../llm/laws.js";

// A separate fast model can classify a request but must not replace the code model.
export function modelRoute(idea: string) {
  const env = process.env;
  const separate =
    !env.LLM_CLI_CMD &&
    (env.LLM_API_URL || env.LLM_API_KEY
      ? env.LLM_FAST_MODEL && env.LLM_FAST_MODEL !== env.LLM_MODEL
      : env.GEMINI_FAST_MODEL && env.GEMINI_FAST_MODEL !== env.GEMINI_MODEL);
  const full =
    !!separate &&
    /имен|назван|виджет|кнопк|баннер|анимац|логотип|кажд.*клет|позици|четн|чётн|интерфейс|мини.?игр|эффект|цвет|поменяй местами/i.test(
      idea,
    );
  return { fast: !full, inline: !separate || full };
}

export function customInstructions(idea: string) {
  const ui =
    /виджет|кнопк|баннер|график|интерфейс|мини.?игр|анимац|окно|клик|нажати|экран|счетчик|счётчик|панел|интерактив|визуал|показыва|таймер|индикатор/i.test(
      idea,
    );
  return (
    `Если каталог не выражает идею точно, сразу верни отдельный формат {"custom":true,"title":"...","summary":"точное краткое правило для голосования","rounds":3,"code":"return {...}","uiCode":"","css":""}. Не смешивай с ops/game. Для стандартных правил используй только каталог.
code — компактное тело функции JS, верни объект синхронных методов. Только нужные хуки: onActivate(ctx), onExpire(ctx), onTurnStart(p,ctx), onRoundEnd(ctx), beforeRoll(p,ctx), afterRoll(dice,isDouble,p,ctx), onPassStart(p,ctx), onLand(tile,p,sum,ctx), onAction(name,payload,ctx), modifyRules(rules,ctx), modifyPrice(kind,amount,target,ctx). Цены возвращай числом без побочных эффектов. Срок уже контролирует движок. Для временных изменений сохрани исходные значения в ctx.storage и восстанови в onExpire. Не добавляй незапрошенные эффекты. Код запускается без импортов, сети, файлов и глобальных API.
ctx: state, rules, board[0..39] (pos,title,kind,owner=цвет либо null,stars,baseCost,badge,tint), living (массив живых игроков), me (инициатор либо null), players, storage (JSON), now (мс), addCard(p,key,delta), swapTiles(a,b), fmt(n), pay(p,n), charge(p,n), transfer(from,to,n), teleport(p,pos), movePlayer(p,steps), randInt(a,b), pick(arr), note(text), fx(type,payload). Игрок p: id,color,displayName,pos,cash,assets,lost,inPrison,cards,jailCards,badge,tint. Для смены имени меняй displayName. Используй данные ctx в момент хода.\n` +
    (ui
      ? `Для виджета uiCode — тело функции React JSX: return {slot:'banner',Component:({state,me,storage,api})=><UI.Button onClick={()=>api.lawAction('action',{})}>Текст</UI.Button>}. Доступны React, UI.Button, UI.Card, UI.Badge, UI.Money, UI.Countdown, UI.Sparkline, Icons, api.now(), api.fmt(n). До 200px высотой, inline style или css. Используй готовые UI.Card и UI.Button, укажи приз и состояние после нажатия, отключи недоступную кнопку. Таймеры на клиенте, без сетевых тиков. Не доверяй payload. Платежи и защита от повтора только на сервере в onAction, ctx.me — нажавший. Один раз за весь закон — одна общая выплата первому нажавшему, храни флаг в storage. Отдельно по игрокам только при явном указании. Верни true для своего действия (при повторе разовой награды true без выплаты), false для чужого.\n`
      : "") +
    "Если для сложной механики нужны дополнительные сведения об API движка, верни custom с описанием без кода. Не используй инструменты."
  );
}

type Patch = Pick<LawRecord, "title" | "summary" | "rounds" | "drawback" | "code" | "uiCode" | "css">;
type Entry = { patch: Patch; until: number };
const caches = new WeakMap<AppDatabase, Map<string, Entry>>();
const pending = new WeakMap<AppDatabase, Map<string, Promise<Record<string, unknown>>>>();
function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function provider() {
  const e = process.env;
  return [e.LLM_CLI_CMD, e.LLM_API_URL, e.LLM_MODEL, e.LLM_FAST_MODEL, e.GEMINI_MODEL, e.GEMINI_FAST_MODEL];
}

// Exact, case-sensitive requests only. Never cache a live VM, storage or a vote.
export function patchCache(db: AppDatabase, state: GameState, color: number, prompt: string) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, (cache = new Map()));
  const key = digest([
    provider(),
    prompt,
    state.roomId,
    color,
    state.round,
    state.rules,
    state.players.map((p) => [p.id, p.color, p.lost]),
    state.laws.map((l) => [l.id, l.createdAt, l.rounds]),
  ]);
  const entry = cache.get(key);
  if (entry && entry.until <= Date.now()) cache.delete(key);
  return {
    hit: cache.get(key)?.patch,
    drop: () => cache.delete(key),
    save({ title, summary, rounds, drawback, code, uiCode, css }: LawRecord) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(key, { until: Date.now() + 30 * 60_000, patch: { title, summary, rounds, drawback, code, uiCode, css } });
    },
  };
}

export function forgetBrokenPatch(db: AppDatabase, law: LawRecord) {
  const cache = caches.get(db);
  if (!cache) return;
  for (const [key, { patch }] of cache) {
    if (patch.code === law.code && patch.uiCode === law.uiCode) cache.delete(key);
  }
}

// Concurrent equal model inputs share only the raw reply. Each caller validates
// it against its own room and gets independent IDs, storage, simulation and vote.
export function requestModel(db: AppDatabase, system: string, message: string, fast: boolean) {
  let calls = pending.get(db);
  if (!calls) pending.set(db, (calls = new Map()));
  const key = digest([provider(), system, message, fast]);
  const current = calls.get(key);
  if (current) return { joined: true, reply: current };
  const reply = invokeLlmJson(system, message, fast).finally(() => calls.delete(key));
  calls.set(key, reply);
  return { joined: false, reply };
}
