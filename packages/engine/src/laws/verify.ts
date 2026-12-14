import { botGameAction } from "./games.js";
import { isLawEffect } from "@govnopoly/shared";
import vm from "node:vm";
import type { GameState, LawRecord } from "@govnopoly/shared";
import { runBotStep } from "../bot.js";
import { activateImplementedLaw, applyGameAction, createRoomState, enforceTimeout, joinRoom } from "../engine.js";
import { defaultRng, type Rng } from "../errors.js";
import { LAW_VM_TIMEOUT_MS, compileLawHooks, validateAndCompileLawUI, validateLawCSS } from "./sandbox.js";

export interface LawVerificationResult {
  ok: boolean;
  uiCompiled: string;
  error?: string;
  stage?: "css" | "ui_compile" | "code_compile" | "empty" | "simulate" | "invariants";
}

function createDeterministicRng(seed = 42): Rng {
  let s = seed >>> 0;
  const next = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  return {
    random: next,
    randInt(min: number, max: number) {
      const lo = Math.ceil(Math.min(min, max));
      const hi = Math.floor(Math.max(min, max));
      return Math.floor(next() * (hi - lo + 1)) + lo;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)];
    },
    shuffle<T>(items: readonly T[]): T[] {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}

function buildSimState(baseState?: GameState): GameState {
  if (baseState && baseState.started && baseState.players.filter((p) => !p.lost).length >= 2) {
    const copy = structuredClone(baseState);
    if (copy.pending?.kind === "law_implementing" || copy.pending?.kind === "law_vote") {
      copy.pending = null;
      copy.phase = "roll";
    }
    return copy;
  }
  let s = createRoomState({ roomId: 9999, roomName: "dry_run", creatorId: 1, capacity: 2, turnTimeout: 30, aiLawsEnabled: true });
  s = joinRoom(s, { id: 1, username: "Тест-1" }, undefined, defaultRng);
  s = joinRoom(s, { id: 2, username: "Тест-2", isBot: true }, undefined, defaultRng);
  s.phase = "roll";
  s.round = 1;
  s.turn = 0;
  s.order = null;
  // Give players one property each so rent/build/pawn hooks get exercised
  s.board[1].owner = 0;
  s.board[3].owner = 0;
  s.board[6].owner = 1;
  return s;
}

export function assertStateInvariants(state: GameState): string | null {
  for (const p of state.players) {
    if (!Number.isFinite(p.cash)) return `У игрока ${p.displayName} некорректный баланс (NaN).`;
    if (!Number.isInteger(p.pos) || p.pos < 0 || p.pos >= state.board.length) {
      return `У игрока ${p.displayName} некорректная позиция: ${p.pos}.`;
    }
  }
  for (const t of state.board) {
    if (!Number.isFinite(t.purchasePrice) || !Number.isFinite(t.rent) || !Number.isFinite(t.branchCost)) {
      return `На клетке ${t.pos} (${t.title}) вычислено NaN в цене/аренде.`;
    }
  }
  if (state.started && state.phase === "resolve" && !state.pending) {
    return "Игра зависла в фазе resolve без активного pending (не сброшена фаза в roll).";
  }
  return null;
}

/**
 * Full compile + dry-run simulation verifier for an AI-generated law patch.
 * Catches syntax errors, runtime exceptions, bot hangs, timeout crashes, and JSON issues
 * BEFORE the law is ever activated in a live match.
 */
export function verifyLawPatch(
  candidate: Pick<LawRecord, "spec" | "effect" | "id" | "title" | "summary" | "drawback" | "rounds" | "prompt" | "code" | "uiCode" | "css" | "proposerColor" | "estimatedSeconds">,
  roomState?: GameState,
  compiledUI?: string,
): LawVerificationResult {
  const code = (candidate.code || "").trim();
  const uiCode = (candidate.uiCode || "").trim();
  const css = (candidate.css || "").trim();

  if (candidate.spec && (code || uiCode || css)) return { ok: false, uiCompiled: "", stage: "code_compile", error: "Шаблон нельзя смешивать с кодом." };
  if (candidate.effect !== undefined && (!isLawEffect(candidate.effect) || code || uiCode || css)) {
    return { ok: false, uiCompiled: "", stage: "code_compile", error: "Некорректный шаблон закона." };
  }
  if (css && !uiCode) {
    return { ok: false, uiCompiled: "", stage: "css", error: "CSS доступен только внутри виджета." };
  }
  if (!candidate.spec && !candidate.effect && !code && !uiCode) {
    return { ok: false, uiCompiled: "", stage: "empty", error: "Патч пуст: нужно заполнить хотя бы одно поле (code, uiCode или css)." };
  }

  const cssErr = validateLawCSS(css);
  if (cssErr) return { ok: false, uiCompiled: "", stage: "css", error: cssErr };

  const uiRes = compiledUI === undefined ? validateAndCompileLawUI(uiCode) : { compiled: compiledUI, error: null };
  if (uiRes.error) return { ok: false, uiCompiled: "", stage: "ui_compile", error: uiRes.error };

  if (code) {
    const compiled = compileLawHooks(code, candidate.title);
    if (compiled.error) {
      return { ok: false, uiCompiled: "", stage: "code_compile", error: compiled.error };
    }
  }

  // The widget receives JSON only. Build the React stubs and walk the component tree
  // inside the same time limit, including initialization and nested components.
  const dryRenderLawUI = (state: GameState, law: LawRecord): string | null => {
    if (!uiRes.compiled) return null;
    try {
      const source = `
        "use strict";
        const {state, law} = JSON.parse(input);
        const noop = () => null;
        const h = (type, props, ...children) => ({
          type, props: { ...props, children: children.length === 1 ? children[0] : children }
        });
        const Fragment = Symbol.for("react.fragment");
        const Icons = new Proxy({}, { get: () => noop });
        const UI = Icons;
        const useState = v => [typeof v === "function" ? v() : v, noop];
        const useMemo = fn => fn();
        const useRef = current => ({current});
        const useCallback = fn => fn;
        const useEffect = noop;
        const React = {createElement: h, Fragment, useState, useMemo, useRef, useCallback, useEffect};
        const widget = (function () {
${uiRes.compiled}
})();
        const Component = typeof widget === "function" ? widget : widget?.Component;
        if (typeof Component !== "function") throw new Error("UI-код должен вернуть компонент или объект с Component.");
        const api = {
          lawAction: async () => {}, fx: noop, now: Date.now,
          fmt: n => String(Math.round(Number(n) || 0)),
          colors: ["#f87171", "#34d399", "#60a5fa", "#fbbf24", "#c084fc"]
        };
        function walk(node, depth = 0) {
          if (depth > 24 || !node || typeof node !== "object") return;
          if (Array.isArray(node)) {
            for (const item of node) walk(item, depth + 1);
          } else {
            walk(typeof node.type === "function" ? node.type(node.props) : node.props?.children, depth + 1);
          }
        }
        walk(Component({state, law, me: state.players[0], storage: law.storage, api}));
      `;
      new vm.Script(source).runInNewContext({ input: JSON.stringify({ state, law }) }, {
        timeout: LAW_VM_TIMEOUT_MS,
        contextCodeGeneration: { strings: false, wasm: false },
        microtaskMode: "afterEvaluate",
      });
      return null;
    } catch (err) {
      return `Ошибка рендера UI-виджета: ${String(err)}`;
    }
  };

  // Dry-run simulation on a cloned game state
  if (code || candidate.effect || candidate.spec) {
    const rng = createDeterministicRng(1337);
    const lawRecord: LawRecord = {
      ...candidate,
      code,
      uiCode,
      uiCompiled: uiRes.compiled,
      css,
      storage: {},
      createdAt: Date.now(),
    };

    try {
      let sim = buildSimState(roomState);
      sim.laws = sim.laws.filter((l) => l.id !== lawRecord.id);
      sim = activateImplementedLaw(sim, lawRecord, rng);

      // Check that the law didn't crash and get auto-cancelled during activation!
      if (!sim.laws.some((l) => l.id === lawRecord.id)) {
        const lastLog = sim.log[sim.log.length - 1]?.text ?? "Закон упал при активации.";
        return { ok: false, uiCompiled: "", stage: "simulate", error: lastLog };
      }

      const inv1 = assertStateInvariants(sim);
      if (inv1) return { ok: false, uiCompiled: "", stage: "invariants", error: inv1 };

      // Dry-render compiled UI widget with real post-activation props to catch runtime JSX errors!
      const uiRenderErr = dryRenderLawUI(sim, sim.laws.find((l) => l.id === lawRecord.id) ?? lawRecord);
      if (uiRenderErr) return { ok: false, uiCompiled: "", stage: "ui_compile", error: uiRenderErr };

      if (candidate.spec?.game && sim.phase==="roll") {
        const actor=sim.players.find(p=>!p.lost && botGameAction(sim,lawRecord,p));
        if (actor) {
          const action = botGameAction(sim,lawRecord,actor)!;
          const played = applyGameAction(sim,actor.id,action,undefined,rng);
          const problem=assertStateInvariants(played);
          if (problem || !played.laws.some(l=>l.id===candidate.id)) {
            return {ok:false,uiCompiled:"",stage:"simulate",error:problem??"Мини-игра не прошла проверку."};
          }
        }
      }

      // Smoke-test custom actions invoked by uiCode (catches mismatched names & onAction crashes early!)
      if (uiCode) {
        const actionNames = new Set<string>();
        const re = /\b(?:lawAction|action\.current)\s*\(\s*['"]([^'"]{1,64})['"]/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(uiCode)) !== null) {
          actionNames.add(m[1]);
          if (actionNames.size >= 6) break;
        }
        const activePlayer = sim.players.find((p) => p.color === sim.turn && !p.lost) ?? sim.players.find((p) => !p.lost);
        if (activePlayer && actionNames.size > 0) {
          for (const actionName of actionNames) {
            let actionSim = structuredClone(sim);
            try {
              actionSim = applyGameAction(
                actionSim,
                activePlayer.id,
                { action: "law_action", lawId: lawRecord.id, name: actionName, payload: {} },
                undefined,
                rng,
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (msg.includes("Неизвестное действие закона")) {
                return {
                  ok: false,
                  uiCompiled: "",
                  stage: "simulate",
                  error: `UI вызывает api.lawAction("${actionName}"), но хук onAction в code не обрабатывает это имя (вернул false).`,
                };
              }
              // Normal domain validation errors (e.g. "Уже использовано в этом круге") are fine
              continue;
            }
            if (!actionSim.laws.some((l) => l.id === lawRecord.id)) {
              const crashLog = [...actionSim.log].reverse().find((l) => l.text.includes("вызвал ошибку"));
              return {
                ok: false,
                uiCompiled: "",
                stage: "simulate",
                error: crashLog?.text ?? `Закон упал при вызове onAction("${actionName}").`,
              };
            }
            // A single shared prize must survive both a double click and a different claimant.
            if (
              actionNames.size === 1 &&
              !actionSim.pending &&
              /(?:один|1)\s+раз\s+за\s+(?:весь\s+)?(?:срок|закон)/i.test(candidate.prompt) &&
              !/кажд|на игрока|на участника|персональн|индивидуальн/i.test(candidate.prompt) &&
              actionSim.players.some((p) => p.id === activePlayer.id && p.cash > activePlayer.cash)
            ) {
              const other = actionSim.players.find((p) => !p.lost && p.id !== activePlayer.id);
              for (const player of [activePlayer, other]) {
                if (!player) continue;
                const repeat = applyGameAction(
                  actionSim,
                  player.id,
                  { action: "law_action", lawId: lawRecord.id, name: actionName, payload: {} },
                  undefined,
                  rng,
                );
                if (
                  repeat.lawFault?.id === lawRecord.id ||
                  repeat.players.some((p, i) => p.cash > actionSim.players[i].cash)
                ) {
                  return {
                    ok: false,
                    uiCompiled: "",
                    stage: "simulate",
                    error:
                      "Нужна одна общая выплата за весь закон. Храни единый флаг в ctx.storage и игнорируй повтор любого игрока.",
                  };
                }
              }
            }
            const invAct = assertStateInvariants(actionSim);
            if (invAct) return { ok: false, uiCompiled: "", stage: "invariants", error: invAct };
          }
        }
      }

      // Exercise a bounded sequence of transitions (roll + resolve/bot/timeout)
      for (let step = 0; step < (candidate.spec ? 5 : 8); step++) {
        if (sim.phase === "finished") break;
        const active = sim.players.find((p) => p.color === sim.turn && !p.lost);
        if (!active) break;

        if (sim.phase === "roll" && !sim.trade) {
          sim = applyGameAction(sim, active.id, { action: "roll" }, undefined, rng);
        } else if (sim.phase === "resolve" && sim.pending) {
          if (sim.pending.kind === "law_prompt") {
            // Try bot auto-decision or timeout
            const botSim = structuredClone(sim);
            const targetColor = botSim.pending?.kind === "law_prompt" ? (botSim.pending.ui.actorColor ?? botSim.turn) : botSim.turn;
            const targetPlayer = botSim.players.find((p) => p.color === targetColor);
            if (targetPlayer) targetPlayer.isBot = true;
            const stepped = runBotStep(botSim, rng);
            if (stepped) sim = stepped;
            else {
              sim.turnTimeout = 30;
              sim.turnDeadline = Date.now() / 1000 - 10;
              sim = enforceTimeout(sim, rng) ?? sim;
            }
          } else {
            sim.turnTimeout = 30;
            sim.turnDeadline = Date.now() / 1000 - 10;
            sim = enforceTimeout(sim, rng) ?? sim;
          }
        } else if (sim.phase === "auction") {
          sim.turnTimeout = 30;
          sim.turnDeadline = Date.now() / 1000 - 10;
          sim = enforceTimeout(sim, rng) ?? sim;
        }

        if (!sim.laws.some((l) => l.id === lawRecord.id)) {
          const crashLog = [...sim.log].reverse().find((l) => l.text.includes("вызвал ошибку"));
          if (sim.lawFault?.id !== candidate.id && sim.round >= (roomState?.round || 1) + candidate.rounds) break;
          return {
            ok: false,
            uiCompiled: "",
            stage: "simulate",
            error: crashLog?.text ?? "Закон вызвал ошибку во время тестового прогона хода.",
          };
        }

        const inv = assertStateInvariants(sim);
        if (inv) return { ok: false, uiCompiled: "", stage: "invariants", error: inv };
      }
    } catch (err) {
      return {
        ok: false,
        uiCompiled: "",
        stage: "simulate",
        error: `Ошибка при тестовом прогоне: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  } else if (uiRes.compiled) {
    const sim = buildSimState(roomState);
    const lawRecord: LawRecord = {
      ...candidate,
      code: "",
      uiCode,
      uiCompiled: uiRes.compiled,
      css,
      storage: {},
      createdAt: Date.now(),
    };
    const uiRenderErr = dryRenderLawUI(sim, lawRecord);
    if (uiRenderErr) return { ok: false, uiCompiled: "", stage: "ui_compile", error: uiRenderErr };
  }

  return { ok: true, uiCompiled: uiRes.compiled };
}
