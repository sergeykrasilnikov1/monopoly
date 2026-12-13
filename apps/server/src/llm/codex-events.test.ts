import { afterEach, expect, it, vi } from "vitest";
import { CodexEvents, enableCodexEvents } from "./codex-events.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("добавляет поток событий только прямому codex exec и поддерживает отключение", () => {
  vi.stubEnv("LLM_CODEX_EVENTS", "");
  const args = ["/bin/codex", "exec", "-o", "file", "-"];
  expect(enableCodexEvents(args)).toBe(true);
  expect(enableCodexEvents(args)).toBe(true);
  expect(args.filter((a) => a === "--json")).toHaveLength(1);
  for (const other of [
    ["claude", "-p"],
    ["bash", "codex", "exec"],
    ["codex", "exec", "resume"],
  ]) {
    expect(enableCodexEvents(other)).toBe(false);
    expect(other).not.toContain("--json");
  }
  vi.stubEnv("LLM_CODEX_EVENTS", "0");
  expect(enableCodexEvents(["codex", "exec"])).toBe(false);
});

const message = (phase: string) =>
  JSON.stringify({ type: "item.completed", item: { type: "agent_message", phase, text: '{"title":"Закон"}' } }) + "\n";
const completed = '{"type":"turn.completed"}\n';
it("читает разбитый по фрагментам финальный ответ только после завершения хода", () => {
  const stream = new CodexEvents();
  expect(stream.push('log\n{"type":"turn.started"}\n' + message("commentary"))).toBeUndefined();
  const line = message("final_answer");
  for (const ch of line) expect(stream.push(ch)).toBeUndefined();
  expect(stream.allowFile).toBe(false);
  expect(stream.push(completed)).toBe('{"title":"Закон"}');
});
it("игнорирует промежуточные сообщения и незавершённые ответы", () => {
  const stream = new CodexEvents();
  expect(stream.push(message("commentary") + completed)).toBeUndefined();
  expect(stream.push(message("final_answer") + '{"type":"turn.failed"}\n' + completed)).toBeUndefined();
  expect(stream.allowFile).toBe(false);
  expect(stream.push('{"type":"turn.started"}\n' + completed)).toBeUndefined();
  expect(stream.allowFile).toBe(true);
});
