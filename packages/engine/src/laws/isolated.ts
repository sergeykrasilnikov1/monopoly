import { execFile } from "node:child_process";
import { runWithContext } from "../context.js";
import type { GameEvent } from "@govnopoly/shared";
import { fileURLToPath } from "node:url";
import { equalJson, type GameState, type LawRecord } from "@govnopoly/shared";
import { cancelBrokenLaw } from "./hooks.js";
import { buildCallbacks } from "../turns.js";
import { finalizeMutation } from "../rooms.js";
import { defaultRng, GameError, requireCond } from "../errors.js";
import { execute, type Candidate, type Operation } from "./operations.js";
import { prepareSources, validateAndCompileLawUI } from "./sandbox.js";
import { verifyLawPatch, assertStateInvariants, type LawVerificationResult } from "./verify.js";

const worker = fileURLToPath(new URL("../worker.mjs", import.meta.url));
const limit = 4 * 1024 * 1024;

const args = [
  "--permission",
  "--disable-proto=throw",
  "--disallow-code-generation-from-strings",
  "--max-old-space-size=96",
  "--no-addons",
  worker,
];
const options = {
  encoding: "utf8",
  env: {},
  cwd: "/",
  timeout: 2500,
  killSignal: "SIGKILL",
  maxBuffer: limit,
} as const;
const failure = "Превышены ограничения процесса закона или произошёл сбой.";

async function serialize(state: GameState, job: Operation, codes: string[], atMs?: number, replay?: number[]) {
  const sources = await prepareSources(codes);
  const input = JSON.stringify({ state, job, sources, atMs, replay });
  requireCond(Buffer.byteLength(input) <= limit, "Превышен размер задания закона.");
  return input;
}

function decode(output: string) {
  const response = JSON.parse(output);
  if (typeof response.error === "string") throw new GameError(response.error);
  return response;
}

// Disposable processes: pre-start up to two, never reuse a process after sending it code.
function createSlot() {
  let finish: (output: string | null) => void;
  const output = new Promise<string | null>((resolve) => {
    finish = resolve;
  });
  const child = execFile(process.execPath, args, { ...options, timeout: 0 }, (error, stdout) =>
    finish(error ? null : stdout),
  );
  child.stdin?.on("error", () => finish(null));
  return { child, output };
}
const idle: ReturnType<typeof createSlot>[] = [];
let enabled = false;
let running = 0;
export function warmLawWorkers() {
  enabled = true;
  while (idle.length < 2) idle.push(createSlot());
}
export function closeLawWorkers() {
  enabled = false;
  for (const { child } of idle.splice(0)) child.kill("SIGKILL");
}

// Verification cannot occupy the slots reserved for live games.
const waiting: Array<() => void> = [];
let playing = 0;
class WorkerTimeout extends GameError {}
async function simulate(input: string, live = false) {
  if (live) {
    if (playing < 4) playing++;
    else {
      requireCond(waiting.length < 64, "Очередь законов заполнена. Повторите действие.");
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  } else {
    requireCond(running < 4, "Идёт проверка других законов. Повторите через несколько секунд.");
    running++;
  }
  try {
    const slot = idle.pop();
    const { child, output } = slot?.child.exitCode === null && !slot.child.signalCode ? slot : createSlot();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = child.kill("SIGKILL");
    }, options.timeout);
    try {
      child.stdin?.end(input);
      const result = await output;
      if (timedOut) throw new WorkerTimeout(failure);
      requireCond(result, failure);
      return decode(result);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    if (live) {
      const next = waiting.shift();
      if (next) next();
      else playing--;
    } else running--;
    if (enabled) warmLawWorkers();
  }
}

// Verification simulates many turns, so never wait for it on the HTTP event loop.
export async function verifyIsolatedLaw(candidate: Candidate, state: GameState): Promise<LawVerificationResult> {
  if (candidate.spec && !candidate.code && !candidate.uiCode && !candidate.css && !state.laws.some((l) => l.code))
    return verifyLawPatch(candidate, state);
  const ui = validateAndCompileLawUI(candidate.uiCode);
  if (ui.error) return { ok: false, stage: "ui_compile", error: ui.error, uiCompiled: "" };
  try {
    const input = await serialize(state, { op: "verify", candidate, compiledUI: ui.compiled }, [
      ...state.laws.map((law) => law.code),
      candidate.code,
    ]);
    const { result } = await simulate(input);
    if (result?.ok === true) return { ok: true, uiCompiled: ui.compiled };
    return { ok: false, stage: "simulate", error: String(result?.error).slice(0, 512), uiCompiled: "" };
  } catch (error) {
    return { ok: false, stage: "simulate", error: String(error), uiCompiled: "" };
  }
}

export type Transition = Exclude<Operation, { op: "verify" }>;
function validateTransition(before: GameState, next: GameState, laws: LawRecord[], job: Transition) {
  const invalid = "Закон нарушил целостность партии.";
  const steps = next.version - before.version;
  const action = job.op === "action" ? job.action : undefined;
  const revisionSteps = next.revision - before.revision;
  requireCond(
    Number.isSafeInteger(next.version) &&
      Number.isSafeInteger(next.revision) &&
      (steps === 1 || (job.op === "join" && steps === 0) || (job.op === "bot" && steps > 1 && steps <= 256)) &&
      (revisionSteps === steps ||
        (revisionSteps === 0 &&
          (job.op === "timeout" || action?.action === "set_timer" || action?.action === "set_fast_mode"))),
    invalid,
  );
  requireCond(
    next.roomId === before.roomId &&
      next.creatorId === before.creatorId &&
      next.roomName === before.roomName &&
      next.capacity === before.capacity &&
      next.aiLawsEnabled === before.aiLawsEnabled &&
      next.board.length === before.board.length &&
      equalJson(next.baseRules, before.baseRules) &&
      next.fastMode === (action?.action === "set_fast_mode" ? action.enabled : before.fastMode) &&
      next.turnTimeout === (action?.action === "set_timer" ? action.timeout : before.turnTimeout) &&
      next.started === before.started &&
      next.players.length <= next.capacity &&
      new Set(next.players.map((p) => p.id)).size === next.players.length &&
      new Set(next.laws.map((l) => l.id)).size === next.laws.length &&
      next.board.every((tile, i) => tile.pos === i && typeof tile.title === "string") &&
      ["lobby", "order", "roll", "resolve", "auction", "finished"].includes(next.phase),
    invalid,
  );
  if (next.pending?.kind === "law_vote" || next.pending?.kind === "law_implementing") {
    const plan =
      job.op === "vote"
        ? { ...job.plan, paid: before.rules.lawCost }
        : before.pending?.kind === "law_vote" || before.pending?.kind === "law_implementing"
          ? before.pending.plan
          : null;
    requireCond(plan && equalJson(plan, next.pending.plan), invalid);
  }
  if (next.phase !== "finished" && action?.action !== "leave") {
    requireCond(
      next.players.length === before.players.length && next.players.some((p) => p.color === next.turn),
      invalid,
    );
  }
  const players = [...before.players, ...(before.finalPlayers ?? [])];
  for (const p of [...next.players, ...(next.finalPlayers ?? [])]) {
    requireCond(
      players.some(
        (old) => old.id === p.id && old.color === p.color && old.isBot === p.isBot && old.username === p.username,
      ) ||
        (job.op === "join" && p.id === job.user.id && p.isBot === Boolean(job.user.isBot)),
      invalid,
    );
  }
  for (const law of next.laws) {
    const original = laws.findLast((l) => l.id === law.id);
    requireCond(
      original &&
        original.proposerColor === law.proposerColor &&
        equalJson(original.spec, law.spec) &&
        original.paid === law.paid &&
        original.code === law.code &&
        original.effect === law.effect &&
        original.uiCompiled === law.uiCompiled &&
        original.uiCode === law.uiCode &&
        original.css === law.css,
      invalid,
    );
  }
  requireCond(!assertStateInvariants(next), invalid);
}

interface Outcome {
  result: GameState | null;
  events: GameEvent[];
  draws: number[];
}

export async function evaluate(state: GameState, job: Transition, atMs: number, replay?: number[]): Promise<Outcome> {
  const laws = "law" in job ? [...state.laws, job.law] : state.laws;
  if (!laws.some((law) => law.code) || job.op === "progress" || (job.op === "action" && job.action.action === "chat")) {
    return runWithContext(atMs, replay, () => execute(state, job) as GameState | null);
  }
  const input = await serialize(
    state,
    job,
    laws.map((l) => l.code),
    atMs,
    replay,
  );
  try {
    const data: Outcome = await simulate(input, true);
    if (data.result === null && (job.op === "bot" || job.op === "timeout" || job.op === "gameTimer")) return data;
    requireCond(data.result && Array.isArray(data.events) && Array.isArray(data.draws), failure);
    validateTransition(state, data.result, laws, job);
    return data;
  } catch (error) {
    const custom = state.laws.filter((law) => law.code);
    if (
      !(error instanceof WorkerTimeout) ||
      replay ||
      custom.length !== 1 ||
      !["action", "bot", "timeout", "gameTimer"].includes(job.op)
    )
      throw error;
    // We cannot know how far a killed process got. Never repeat the action.
    return runWithContext(atMs, undefined, () => {
      const restored = structuredClone(state);
      restored.fx = [];
      const law = custom[0];
      cancelBrokenLaw(restored, law.id, law.title, "worker", failure, buildCallbacks(defaultRng));
      return finalizeMutation(restored, true, defaultRng);
    });
  }
}
