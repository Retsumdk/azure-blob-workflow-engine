import { WorkflowEngine, builtinHandlers } from "./engine.js";
import { MemoryBlobStore } from "./blob/memory.js";
import type { WorkflowDef } from "./types.js";

const DEMO_WORKFLOW: WorkflowDef = {
  name: "demo-pipeline",
  tasks: [
    { id: "extract", handler: "echo", params: { text: "alpha\nbeta\ngamma\n" } },
    { id: "shout", handler: "transform", dependsOn: ["extract"], params: { op: "uppercase" } },
    { id: "summarize", handler: "count", dependsOn: ["shout"] },
    { id: "combine", handler: "join", dependsOn: ["shout", "summarize"], params: { separator: " | " } },
  ],
};

export async function runDemo(log: (line: string) => void): Promise<void> {
  log("demo: 4-task fan-out/fan-in pipeline on an in-memory blob store");
  const engine = new WorkflowEngine({
    store: new MemoryBlobStore(),
    handlers: builtinHandlers(),
  });
  const report = await engine.run(DEMO_WORKFLOW, { runId: "demo" });
  const summarize = report.tasks.find((t) => t.id === "summarize");
  const summary = summarize?.result?.summary ?? "(no summary)";
  log(`demo: workflow ${report.workflow} run ${report.runId} -> ${report.status} in ${report.durationMs}ms`);
  log(`demo: summarize task: ${JSON.stringify(summary)}`);
  log('demo: expected status "succeeded" and a summary counting 3 lines / 3 words');
  if (report.status !== "succeeded") {
    throw new Error(`demo failed: ${report.status}`);
  }
}
