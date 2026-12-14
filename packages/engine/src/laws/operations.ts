import { expireGames } from "./timers.js";
import type { GameAction, GameState, LawPlan, LawRecord } from "@govnopoly/shared";
import { runBotStep } from "../bot.js";
import * as engine from "../engine.js";
import { verifyLawPatch } from "./verify.js";

export type Candidate = Parameters<typeof verifyLawPatch>[0];
export type Operation =
  | { op: "progress"; attempt: number; stage: string }
  | { op: "verify"; candidate: Candidate; compiledUI: string }
  | { op: "activate" | "replace"; law: LawRecord }
  | { op: "vote"; userId: number; plan: LawPlan }
  | { op: "fail"; message: string }
  | { op: "join"; user: engine.JoinUserParams; connected?: number[] }
  | { op: "action"; userId: number; action: GameAction; revision?: number }
  | { op: "timeout" | "bot" | "gameTimer" };

export function execute(state: GameState, job: Operation) {
  switch (job.op) {
    case "progress":
      if (state.pending?.kind !== "law_implementing") throw new Error("Проект устарел.");
      return {
        ...state,
        fx: [],
        pending: { ...state.pending, attempt: job.attempt, stage: job.stage },
        version: state.version + 1,
      };
    case "verify":
      return verifyLawPatch(job.candidate, state, job.compiledUI);
    case "activate":
      return engine.activateImplementedLaw(state, job.law);
    case "replace":
      return engine.replaceImplementedLaw(state, job.law.id, job.law);
    case "vote":
      return engine.startLawVote(state, job.userId, job.plan);
    case "fail":
      return engine.failLawImplementation(state, job.message);
    case "join":
      return engine.joinRoom(state, job.user, job.connected && new Set(job.connected));
    case "action":
      return engine.applyGameAction(state, job.userId, job.action, job.revision);
    case "gameTimer":
      return expireGames(state);
    case "timeout":
      return engine.enforceTimeout(state);
    case "bot":
      return runBotStep(state);
  }
}
