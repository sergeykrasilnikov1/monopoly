import { intentFor } from "./intent.js";
import { createHash, randomUUID } from "node:crypto";
import {
  checkCompatibility,
  describeLaw,
  games,
  localSpec,
  normalizeIdea,
  operations,
  parseLawSpec,
  themes,
  type GameState,
  type LawPlan,
  type LawPreview,
  type LawRecord,
  type LawSpec,
} from "@govnopoly/shared";
import { GameError, verifyIsolatedLaw } from "@govnopoly/engine";
import type { AppDatabase } from "../db.js";
import { checkPromptSafety, hasExternalLlm, implementLawWithSelfHeal, verifyDraft } from "../llm/laws.js";
import { customInstructions, modelRoute, patchCache, requestModel } from "./custom.js";

type Request = { prompt?: string; spec?: unknown; presetId?: string; revision: number };
type Progress = (stage: string) => void;

function instructions(prompt: string, inline: boolean) {
  const groups: [RegExp, string[]][] = [
    [
      /налог|цен|аренд|компан|денег|покуп|бизнес|рынок|курс|инфляц|дивиденд|такси/,
      ["rent", "purchase", "tax", "taxi", "marketCrash", "freeze", "nationalize", "dividend"],
    ],
    [
      /ход|кубик|дубл|движ|старт|портал/,
      [
        "move",
        "teleport",
        "portal",
        "adjacentPortal",
        "reverse",
        "diceCount",
        "diceSides",
        "startBonus",
        "gold",
        "maxDoubles",
      ],
    ],
    [
      /банк|кредит|залог|выкуп|долг/,
      ["loanInterestPercent", "loanRounds", "loan_debt", "pawn", "pawnRounds", "unpawn", "cheap_unpawn", "buyback"],
    ],
    [
      /аукцион|казино|сделк|стро|филиал|монопол/,
      [
        "casinoSides",
        "casinoMaxPicks",
        "casino_bet",
        "casino_payout",
        "auctionStep",
        "auction_start",
        "freeBuild",
        "branch",
        "maxStars",
        "buildPerTurn",
        "maxTradesPerTurn",
        "tradeBuilt",
        "unevenBuild",
      ],
    ],
    [
      /карт|игрок|штраф|бонус|тюрьм|защит|удо|вето|субсиди|союз|провер/,
      [
        "jail",
        "bail",
        "prisonMaxTries",
        "veto",
        "shield",
        "subsidy",
        "inspection",
        "steal",
        "robin",
        "alliance",
        "trap",
        "treasure",
      ],
    ],
  ];
  const normalized = normalizeIdea(prompt);
  const selected = new Set(groups.filter(([pattern]) => pattern.test(normalized)).flatMap(([, keys]) => keys));
  const catalog = Object.entries(operations)
    .filter(([key]) => !selected.size || selected.has(key) || ["pay", "fine", "lottery"].includes(key))
    .map(([k, v]) => k + "=" + v.label + " " + v.min + ".." + v.max + v.unit + (v.event ? "*" : ""))
    .join("; ");
  return `Закон настольной игры. Верни один компактный JSON-объект без Markdown и пояснений. Для опасных запросов {"reject":"причина"}. Точно соблюдай числа и смысл.
{"version":1,"title":"русское название","theme":"luxury","rounds":3,"ops":[{"type":"pay","value":500,"when":"turn","target":"actor"}],"game":{"type":"wheel","rewards":[800,-300]}}
От 1 до 8 кругов, 0–6 операций, одна игра необязательна. Только * принимает when=activate|round|turn|start|double|land|expire и target=actor|all|rich|poor|random. Не добавляй игру или эффекты из примера, если о них не просили. Неизменённые правила пропускай. Указывай value целым числом. Для цен 100 = без изменений, снижение на 30% = 70, повышение на 40% = 140, удвоение = 200. turn — начало хода, round — конец круга, start — проход через Старт.
Операции: ${catalog}.
Игры: ${Object.keys(games)}. Если даны призы, укажи rewards в рублях со знаками, штрафы отрицательные. seconds — целые секунды для quiz, bomb, auction. Темы: ${Object.keys(themes)}.
${inline ? customInstructions(prompt) : 'Если идея не выражается этими правилами, верни {"custom":true,"title":"...","summary":"точное правило","rounds":3}. Не подменяй идею.'}`;
}

function compatibility(state: GameState, spec?: LawSpec) {
  const remaining = state.laws.slice(Math.max(0, state.laws.length - state.rules.maxActiveLaws + 1));
  const warnings = state.laws.length >= state.rules.maxActiveLaws ? ["Вместо «" + state.laws[0].title + "»"] : [];
  if (remaining.some((l) => l.code) || !spec) warnings.push("Совместимость произвольного кода проверяется симуляцией.");
  if (spec) {
    const active = remaining.flatMap((l) => {
      if (l.spec) return [l.spec];
      const legacy = {
        rent: "взлёт аренды",
        reverse: "обратное движение",
        wheel: "колесо",
        goldenDice: "золотые кубики",
        discount: "свободный рынок",
      };
      return l.effect ? [localSpec(legacy[l.effect])!] : [];
    });
    const message = checkCompatibility(spec, active);
    const allOps = [...active, spec].flatMap((l) => l.ops);
    const picks = allOps.find((o) => o.type === "casinoMaxPicks")?.value;
    const sides = allOps.find((o) => o.type === "casinoSides")?.value ?? state.baseRules.casinoSides;
    if (picks && picks > sides) {
      throw new GameError("Столько чисел нельзя выбрать в казино.");
    }
    return { message, warnings };
  }
  return { message: "Проверка на копии партии пройдена", warnings };
}

export async function prepareLaw(db: AppDatabase, state: GameState, color: number, request: Request, progress: Progress) {
  const started = performance.now();
  const timing: Record<string, number> = {};
  let last = started;
  const stage = (name: string) => {
    const now = performance.now();
    timing[name] = (timing[name] ?? 0) + Math.round(now - last);
    last = now;
  };
  let source: LawPreview["source"] = "local";
  const prompt = request.prompt?.trim() ?? "";
  const id = randomUUID();
  const key = createHash("sha256")
    .update("v2|" + normalizeIdea(prompt))
    .digest("hex");
  let spec: LawSpec | undefined;
  let prepared: LawRecord | undefined;
  let plan: LawPlan = { id, title: "", summary: "", prompt, rounds: 3, estimatedSeconds: 0, drawback: "" };
  let verified = false;
  let modelCalls = 0;
  let savePatch: ((record: LawRecord) => void) | undefined;
  try {
    progress("Подбираем механику");
    checkPromptSafety(prompt);
    if (request.presetId) {
      const saved = db.getLawPreset(request.presetId);
      if (!saved) throw new GameError("Пресет не найден.");
      source = "preset";
      plan = {
        ...plan,
        presetId: saved.id,
        title: saved.title,
        summary: saved.summary,
        prompt: saved.prompt,
        drawback: saved.drawback,
        rounds: saved.rounds,
      };
      spec = saved.spec;
      prepared = { ...saved, ...plan, proposerColor: color, storage: {}, createdAt: Date.now() };
    } else if (request.spec) {
      spec = parseLawSpec(request.spec);
    } else {
      if (prompt.length < 4) throw new GameError("Опишите идею закона.");
      const intent = intentFor(prompt);
      spec = db.cachedSpec(key);
      if (spec) source = "cache";
      else {
        spec = localSpec(prompt) ?? undefined;
        if (spec) {
          try {
            intent.check(spec);
          } catch {
            spec = undefined;
          }
        }
      }
      stage("lookup");
      if (!spec) {
        if (!hasExternalLlm())
          throw new GameError("Не удалось подобрать механику. Выберите пример или откройте конструктор.");
        const patch = patchCache(db, state, color, prompt);
        if (patch.hit) {
          progress("Проверяем сохранённый код в текущей партии");
          const { title, summary, rounds, drawback } = patch.hit;
          const fresh = { ...plan, title, summary, rounds, drawback };
          try {
            prepared = await verifyDraft(patch.hit, fresh, color, state);
            plan = fresh;
            verified = true;
            source = "cache";
          } catch (err) {
            if (!(err instanceof GameError)) throw err;
            patch.drop();
            stage("simulation");
          }
        }
        const route = modelRoute(prompt);
        let error = "";
        for (let attempt = 0; !prepared && attempt < 2; attempt++) {
          progress(attempt ? "Уточняем параметры" : "Модель составляет закон");
          let raw: Record<string, unknown>;
          try {
            const call = requestModel(
              db,
              instructions(prompt, route.inline),
              JSON.stringify({ idea: prompt, error }),
              route.fast,
            );
            if (!call.joined) modelCalls++;
            raw = await call.reply;
          } catch (err) {
            if (!(err instanceof SyntaxError)) throw err;
            error = "Нужен корректный JSON-объект.";
            continue;
          }
          if (raw.reject || raw.safe === false) throw new GameError(String(raw.reject || "Запрос отклонён.").slice(0, 200));
          if (
            raw.custom === true &&
            typeof raw.title === "string" &&
            raw.title.trim() &&
            typeof raw.summary === "string" &&
            raw.summary.trim()
          ) {
            if (raw.ops !== undefined || raw.game !== undefined || raw.spec !== undefined) {
              error = "Не смешивай правила каталога с произвольным кодом.";
              continue;
            }
            if (intent.rounds !== undefined && intent.rounds !== raw.rounds) {
              error = "Нужен срок в кругах " + intent.rounds;
              continue;
            }
            source = "custom";
            savePatch = patch.save;
            plan = {
              ...plan,
              title: raw.title.slice(0, 80),
              summary: raw.summary.slice(0, 600),
              rounds:
                typeof raw.rounds === "number" && Number.isInteger(raw.rounds) ? Math.max(1, Math.min(8, raw.rounds)) : 3,
            };
            checkPromptSafety(plan.title + " " + plan.summary);
            stage("model");
            prepared = await implementLawWithSelfHeal(
              plan,
              state,
              color,
              (_, msg, phase) => {
                if (phase === "implementation") modelCalls++;
                stage(phase === "simulation" ? "implementation" : "simulation");
                progress(msg);
              },
              route.inline && (raw.code || raw.uiCode) ? raw : undefined,
            );
            verified = true;
            break;
          }
          try {
            spec = intent.parseModel(raw);
            source = "model";
            break;
          } catch (err) {
            spec = undefined;
            error = String(err);
          }
        }
        if (!spec && !prepared) throw new GameError("Неподдерживаемая механика. " + error);
        stage(verified ? "simulation" : "model");
      }
      if (source === "cache" && spec) intent.check(spec);
    }
    progress("Сверяем правила с активными законами");
    const { message, warnings } = compatibility(state, spec);
    if (spec) {
      checkPromptSafety(spec.title);
      plan = { ...plan, spec, title: spec.title, rounds: spec.rounds, summary: describeLaw(spec) };
    }
    plan = { ...plan, compatibility: [message, ...warnings].join(" "), preparedId: id };
    const record: LawRecord = {
      code: "",
      uiCode: "",
      uiCompiled: "",
      css: "",
      effect: spec?.game?.type === "wheel" ? "wheel" : undefined,
      ...prepared,
      ...plan,
      storage: {},
      createdAt: Date.now(),
      proposerColor: color,
    };
    stage("rules");
    if (!verified) {
      progress("Проверяем ходы, таймеры и баланс");
      const result = await verifyIsolatedLaw(record, state);
      if (!result.ok) throw new GameError(result.error || "Ошибка симуляции.");
      record.uiCompiled = result.uiCompiled;
    }
    if (!verified) stage("simulation");
    if (spec && prompt && !request.spec && !request.presetId && source !== "cache") db.cacheSpec(key, spec);
    if (record.code || record.uiCode) savePatch?.(record);
    timing.total = Math.round(performance.now() - started);
    const preview: LawPreview = { plan, source, warnings, timing, modelCalls };
    return { record, preview };
  } catch (err) {
    if (err instanceof GameError) throw err;
    throw new GameError(err instanceof Error ? err.message.slice(0, 300) : "Не удалось проверить закон.");
  }
}
