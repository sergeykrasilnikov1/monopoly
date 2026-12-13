import { nowMs, randomUnit } from "../context.js";
import { DEFAULT_RULES } from "@govnopoly/shared";
import vm from "node:vm";
import { createRequire } from "node:module";
import type { TransformOptions } from "esbuild";

// The restricted worker cannot start esbuild. Only pass transpiled data across the boundary.
type Sources = [string, string][];
let prepared: Map<string, string> | undefined;
export function usePreparedSources(sources: Sources) {
  prepared = new Map(sources);
}

const cache = new Map<string, string>();
function transform(source: string, options: TransformOptions): string {
  if (prepared) {
    const compiled = prepared.get(source);
    if (!compiled) throw new Error("Исходный код отсутствует в задании.");
    return compiled;
  }
  let compiled = cache.get(source);
  if (!compiled) {
    const { transformSync } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
    compiled = transformSync(source, options).code;
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(source, compiled);
  }
  return compiled;
}

export const MAX_LAW_CODE_CHARS = 18_000;
export const MAX_LAW_UI_CHARS = 22_000;
export const MAX_LAW_CSS_CHARS = 12_000;
export const LAW_VM_TIMEOUT_MS = 180;

export const ALLOWED_HOOK_NAMES = [
  "onActivate",
  "onExpire",
  "modifyRules",
  "modifyPrice",
  "beforeRoll",
  "afterRoll",
  "onPassStart",
  "onLand",
  "onTurnStart",
  "onRoundEnd",
  "onAction",
  "onTimeout",
  "botDecide",
] as const;

export type LawHookName = (typeof ALLOWED_HOOK_NAMES)[number];

export type CompiledLawHooks = Partial<Record<LawHookName, (...args: unknown[]) => unknown>>;

const FORBIDDEN_BACKEND_RE = new RegExp(
  [
    "\\b(?:process|require|module|exports|global|globalThis|Buffer|Deno|Bun)\\b",
    "\\b(?:child_process|worker_threads|fs|net|http|https|dgram|tls|vm|os|path)\\b",
    "\\b(?:eval|Function|AsyncFunction|GeneratorFunction)\\s*\\(",
    "\\bimport\\s*(?:\\(|['\"])",
    "\\b__proto__\\b",
    "\\.\\s*constructor\\s*\\.\\s*constructor\\b",
    "\\b(?:Proxy|Reflect)\\b",
    "\\b(?:setTimeout|setInterval|setImmediate|fetch|WebSocket)\\b",
  ].join("|"),
  "i",
);

const FORBIDDEN_CSS_RE = /<\/style|@import\b|url\s*\(|javascript:|expression\s*\(/i;

const FORBIDDEN_UI_RE = new RegExp(
  [
    "\\b(?:process|require|module|Buffer|dangerouslySetInnerHTML)\\b",
    "\\b(?:document\\s*\\.\\s*cookie|localStorage|sessionStorage|indexedDB)\\b",
    "\\b(?:window\\s*\\.\\s*location|location\\s*\\.\\s*(?:href|assign|replace|reload))\\b",
    "\\b(?:XMLHttpRequest|WebSocket|sendBeacon|globalThis)\\b",
    "\\b(?:window|document)\\s*\\[",
    "\\b(?:self|top|parent|frames)\\s*\\.\\s*(?:location|eval|fetch|Function|XMLHttpRequest|WebSocket|localStorage|sessionStorage|document)\\b",
    "\\b(?:fetch|eval|Function)\\s*\\(",
    "\\bimport\\s*\\(",
    "\\b__proto__\\b",
  ].join("|"),
  "i",
);

export function validateLawCSS(css: string): string | null {
  if (!css) return null;
  if (typeof css !== "string") return "CSS-патч должен быть строкой.";
  if (css.length > MAX_LAW_CSS_CHARS) return `CSS-патч превышает лимит (${MAX_LAW_CSS_CHARS} символов).`;
  if (FORBIDDEN_CSS_RE.test(css)) return "CSS-патч содержит запрещённую конструкцию.";
  return null;
}

export function validateAndCompileLawUI(uiCode: string): { compiled: string; error: string | null } {
  if (uiCode === "") return { compiled: "", error: null };
  if (typeof uiCode !== "string") return { compiled: "", error: "UI-код закона должен быть строкой." };
  if (uiCode.length > MAX_LAW_UI_CHARS) {
    return { compiled: "", error: `UI-код превышает лимит (${MAX_LAW_UI_CHARS} символов).` };
  }
  const match = FORBIDDEN_UI_RE.exec(uiCode);
  if (match) {
    return { compiled: "", error: `UI-код содержит запрещённое API: ${match[0]}.` };
  }

  // Wrap bare JSX component function body or accept `function LawWidget(...)` / `return ...`
  const trimmed = uiCode.trim();
  const isModuleLike = /\bexport\s+default\b/.test(trimmed);
  let sourceToTransform = trimmed;
  if (isModuleLike) {
    sourceToTransform = trimmed.replace(/\bexport\s+default\b/, "const __LAW_WIDGET__ =") + "\nreturn __LAW_WIDGET__;";
  }

  try {
    const wrapped = `function __buildWidget(React, h, Fragment, Icons, UI, useState, useEffect, useMemo, useRef, useCallback) {\n${sourceToTransform}\n}`;
    const result = transform(wrapped, {
      loader: "tsx",
      jsx: "transform",
      jsxFactory: "h",
      jsxFragment: "Fragment",
      target: "es2022",
    });
    // Strip outer wrapper so browser calls new Function("React", "h", "Fragment", "Icons", "UI", "useState", ..., compiled)
    const body = result.trim();
    const openIdx = body.indexOf("{");
    const closeIdx = body.lastIndexOf("}");
    if (openIdx === -1 || closeIdx <= openIdx) {
      return { compiled: "", error: "Не удалось скомпилировать UI-компонент." };
    }
    return { compiled: body.slice(openIdx + 1, closeIdx).trim(), error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { compiled: "", error: `Синтаксическая ошибка в UI-компоненте (TSX/JSX): ${msg}` };
  }
}

export function validateLawCode(code: string): string | null {
  if (code === "") return null;
  if (typeof code !== "string") return "Код закона должен быть строкой.";
  if (code.length > MAX_LAW_CODE_CHARS) {
    return `Код закона превышает лимит (${MAX_LAW_CODE_CHARS} символов).`;
  }
  const match = FORBIDDEN_BACKEND_RE.exec(code);
  if (match) {
    return `Запрещённая конструкция в коде закона: ${match[0]}.`;
  }
  return null;
}

function backendSource(code: string) {
  const normalized = code.trim().replace(/\bexport\s+default\b/, "return ");
  return `function __defineLaw__(defineLaw, fmtMoney, DEFAULT_RULES) {\n${normalized}\n}`;
}

export async function prepareSources(codes: string[]): Promise<Sources> {
  return Promise.all([...new Set(codes.filter(Boolean))].map(async (code): Promise<[string,string]> => {
    const error = validateLawCode(code);
    if (error) throw new Error(error);
    const source = backendSource(code);
    let compiled = cache.get(source);
    if (!compiled) {
      const esbuild = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
      compiled = (await esbuild.transform(source, { loader: "ts", target: "es2022" })).code;
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(source, compiled);
    }
    return [source, compiled];
  }));
}

// Share parsed scripts, never a live context across games or verification runs.
const initRuntime = new vm.Script(`((time, seed, NativeDate) => {
  globalThis.Date = new Proxy(NativeDate, {
    apply: () => new NativeDate(time).toString(),
    construct: (target, args) => new NativeDate(...(args.length ? args : [time])),
    get: (target, key) => key === "now" ? () => time : target[key]
  });
  Math.random = () => {
    let t = seed = (seed + 0x6D2B79F5) >>> 0;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
})(__time, __seed, Date)`);
const scripts = new Map<string, vm.Script>();
const CACHE_LIMIT = 128;

export function compileLawHooks(code: string, lawTitle = "Закон"): {
  hooks: CompiledLawHooks | null;
  context: vm.Context | null;
  error: string | null;
} {
  if (!code || !code.trim()) {
    return { hooks: {}, context: null, error: null };
  }
  const staticErr = validateLawCode(code);
  if (staticErr) {
    return { hooks: null, context: null, error: staticErr };
  }

  try {
    let script = scripts.get(code);
    if (!script) {
      const jsBody = transform(backendSource(code), { loader: "ts", target: "es2022" });
      script = new vm.Script(`
        "use strict";
        let captured;
        const defineLaw = def => (captured = def);
        const fmtMoney = n => Math.trunc(n).toString().replace(/\\B(?=(\\d{3})+(?!\\d))/g, " ");
        const defaults = Object.freeze(${JSON.stringify(DEFAULT_RULES)});
        const returned = (${jsBody})(defineLaw, fmtMoney, defaults);
        const hooks = returned ?? captured;
        hooks && typeof hooks === "object" ? Object.fromEntries(Object.entries(hooks)) : null;
      `, { filename: "law.js" });
      if (scripts.size >= CACHE_LIMIT) scripts.delete(scripts.keys().next().value!);
      scripts.set(code, script);
    }
    const context = vm.createContext(Object.create(null), {
      name: `law:${lawTitle}`,
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    });
    // Only pass numbers across the boundary. Keep all functions in the VM realm.
    context.__time = nowMs();
    context.__seed = Math.floor(randomUnit() * 4294967296);
    initRuntime.runInContext(context, { timeout: LAW_VM_TIMEOUT_MS });
    const rawHooks = script.runInContext(context, { timeout: LAW_VM_TIMEOUT_MS });
    if (!rawHooks || typeof rawHooks !== "object") {
      return {
        hooks: null,
        context: null,
        error: "Код закона должен вернуть объект с хуками (например, `return { modifyRules(rules) { ... } }`).",
      };
    }

    const hooks: CompiledLawHooks = {};
    const allowedSet = new Set<string>(ALLOWED_HOOK_NAMES);
    let hookCount = 0;
    for (const [key, val] of Object.entries(rawHooks)) {
      if (typeof val === "function" && allowedSet.has(key)) {
        hooks[key as LawHookName] = val as (...args: unknown[]) => unknown;
        hookCount++;
      }
    }
    if (hookCount === 0) {
      return {
        hooks: null,
        context: null,
        error: `Закон не содержит ни одного допустимого хука (${ALLOWED_HOOK_NAMES.join(", ")}).`,
      };
    }

    return { hooks, context, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { hooks: null, context: null, error: `Ошибка компиляции закона: ${msg}` };
  }
}

const INVOKE_SCRIPT = new vm.Script("__lawHookFn__(...__lawHookArgs__)", { filename: "law_hook_call.js" });

export function invokeInSandbox<T>(
  context: vm.Context,
  fn: (...args: unknown[]) => unknown,
  args: unknown[],
): T {
  const keyFn = "__lawHookFn__";
  const keyArgs = "__lawHookArgs__";
  const g = context as Record<string, unknown>;
  const prevFn = g[keyFn];
  const prevArgs = g[keyArgs];
  g[keyFn] = fn;
  g[keyArgs] = args;
  try {
    return INVOKE_SCRIPT.runInContext(context, { timeout: LAW_VM_TIMEOUT_MS }) as T;
  } finally {
    if (prevFn === undefined) delete g[keyFn];
    else g[keyFn] = prevFn;
    if (prevArgs === undefined) delete g[keyArgs];
    else g[keyArgs] = prevArgs;
  }
}
