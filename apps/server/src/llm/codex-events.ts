import path from "node:path";

// Only change the protocol for direct "codex exec" invocations, never shell wrappers.
export function enableCodexEvents(args: string[]) {
  if (
    !/^codex(?:\.exe)?$/i.test(path.basename(args[0] ?? "")) ||
    args[1] !== "exec" ||
    ["resume", "review", "fork"].includes(args[2]) ||
    process.env.LLM_CODEX_EVENTS === "0"
  )
    return false;
  if (!args.includes("--json")) args.splice(2, 0, "--json");
  return true;
}

export class CodexEvents {
  private pending = "";
  private final = "";
  private status: "idle" | "running" | "failed" | "completed" = "idle";
  get allowFile() {
    return this.status === "idle" || this.status === "completed";
  }

  push(chunk: string): string | undefined {
    const lines = (this.pending + chunk).split("\n");
    this.pending = lines.pop()!;
    for (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event?.type === "turn.started") {
        this.final = "";
        this.status = "running";
      } else if (event?.type === "turn.failed") {
        this.status = "failed";
        this.final = "";
      } else if (
        event?.type === "item.completed" &&
        event.item?.type === "agent_message" &&
        event.item.phase === "final_answer" &&
        typeof event.item.text === "string"
      ) {
        this.final = event.item.text.trim();
      } else if (event?.type === "turn.completed" && this.status !== "failed") {
        this.status = "completed";
        if (this.final) return this.final;
      }
    }
  }
}
