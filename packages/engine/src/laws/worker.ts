import { runWithContext } from "../context.js";
import { execute } from "./operations.js";
import { usePreparedSources } from "./sandbox.js";

if (!process.permission || process.permission.has("child") || process.permission.has("fs.write")) {
  throw new Error("Требуется ограниченный процесс.");
}
try {
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { state, job, sources, atMs, replay } = JSON.parse(input);
  usePreparedSources(sources);
  process.stdout.write(
    JSON.stringify(
      job.op === "verify" ? { result: execute(state, job) } : runWithContext(atMs, replay, () => execute(state, job)),
    ),
  );
} catch (error) {
  process.stdout.write(JSON.stringify({ error: String(error instanceof Error ? error.message : error).slice(0, 512) }));
}
