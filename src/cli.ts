#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import type { Logger, RunReport } from "./types.js";
import { BlobStoreError, WorkflowError } from "./errors.js";
import { createBlobStore } from "./blob/index.js";
import { consoleLogger, silentLogger } from "./logger.js";
import { WorkflowEngine, builtinHandlers } from "./engine.js";

interface RunOptions {
  readonly workflow: string | undefined;
  readonly store: string;
  readonly runId?: string | undefined;
  readonly concurrency: number | undefined;
  readonly maxRetries: number | undefined;
  readonly silent: boolean;
}

function usage(): string {
  return `azure-blob-workflow-engine — run file-based data pipelines over a blob store

Usage:
  abwe demo                                   Run the built-in demo pipeline
  abwe run --workflow <file.json> [options]

Run options:
  --workflow <path>     Workflow JSON file (see schema below)
  --store <uri>         memory:// | file://<root> | azure://<account>/<container>?key=...|sas=...  (default: memory://)
  --run-id <id>         Run identifier (default: run-<timestamp>)
  --concurrency <n>     Max tasks executing at once (default: 4)
  --max-retries <n>     Retries per failing task (default: 2)
  --silent              Suppress per-task log lines

Workflow JSON schema:
  {
    "name": "my-pipeline",
    "tasks": [
      { "id": "extract",  "handler": "echo", "params": { "text": "a\\nb\\n" } },
      { "id": "shape",    "handler": "transform", "dependsOn": ["extract"], "params": { "op": "uppercase" } },
      { "id": "ingest",   "handler": "write", "dependsOn": ["shape"], "params": { "key": "out/shape.txt" } }
    ]
  }

Built-in handlers: echo, noop, read, write, copy, transform, lines, replace, count, join
`;
}

export interface ParsedRunOptions {
  concurrency: number;
  maxRetries: number;
  runId?: string;
}

export function parseRunOptions(values: Readonly<Record<string, string | undefined>>): ParsedRunOptions {
  const parsePositive = (name: string, raw: string | undefined): number | undefined => {
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(`${name} must be a positive integer`);
    }
    return n;
  };
  return {
    concurrency: parsePositive("concurrency", values.concurrency) ?? 4,
    maxRetries: parsePositive("max-retries", values["max-retries"]) ?? 2,
    runId: values["run-id"],
  };
}

export function parseParams(raw: string): Record<string, unknown> {
  if (raw.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`invalid --params JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("invalid --params: expected a JSON object");
  }
  return parsed as Record<string, unknown>;
}

export function renderWorkflowJson(wf: { name: string; tasks: readonly unknown[] }): string {
  return `${JSON.stringify(wf, null, 2)}\n`;
}

function pad(status: "succeeded" | "failed" | "skipped"): string {
  return status === "succeeded" ? "✓" : status === "failed" ? "✗" : "−";
}

export function formatReport(report: RunReport): string {
  const lines: string[] = [];
  lines.push(`${report.workflow}: ${report.status} in ${report.finishedAt - report.startedAt}ms (run ${report.runId}, ${report.tasks.length} task${report.tasks.length === 1 ? "" : "s"})`);
  for (const task of report.tasks) {
    if (task.status === "succeeded") {
      lines.push(`  ${pad(task.status)} ${task.id} (${task.attempts} attempt${task.attempts === 1 ? "" : "s"}, ${task.durationMs}ms${task.blobKey === undefined ? "" : `, ${task.blobKey}`})`);
    } else {
      lines.push(`  ${pad(task.status)} ${task.id} (${task.reason ?? "no reason recorded"})`);
    }
  }
  if (report.failure !== undefined) {
    lines.push(`  failure: task ${report.failure.taskId} after ${report.failure.attempts} attempt(s): ${report.failure.message}`);
  }
  return lines.join("\n");
}

export async function run(argv: readonly string[]): Promise<number> {
  const args = [...argv];
  const command = args.shift();

  if (command === "demo") {
    const { runDemo } = await import("./demo.js");
    await runDemo((line) => console.log(line));
    return 0;
  }

  if (command !== "run") {
    console.error(usage());
    return 2;
  }

  let opts: RunOptions;
  try {
    const values: Record<string, string | undefined> = {};
    const flags: Record<string, "string" | "boolean"> = {
      workflow: "string",
      store: "string",
      silent: "boolean",
      "run-id": "string",
      concurrency: "string",
      "max-retries": "string",
    };
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
      const name = arg.slice(2);
      const kind = flags[name];
      if (kind === undefined) throw new Error(`unknown option: --${name}`);
      if (kind === "boolean") {
        values[name] = "true";
      } else {
        const value = args[i + 1];
        if (value === undefined) throw new Error(`--${name} requires a value`);
        values[name] = value;
        i += 1;
      }
    }
    const { readFile } = await import("node:fs/promises");
    opts = {
      workflow: values.workflow,
      store: values.store ?? "memory://",
      silent: values.silent === "true",
      ...parseRunOptions(values),
    };
    if (opts.workflow !== undefined && (await readFile(opts.workflow, "utf8")).length === 0) {
      throw new Error(`workflow file is empty: ${opts.workflow}`);
    }
  } catch (err) {
    console.error(`${err instanceof Error ? err.message : String(err)}\n\n${usage()}`);
    return 2;
  }

  try {
    const { readFile } = await import("node:fs/promises");
    if (opts.workflow === undefined) {
      console.error(usage());
      return 2;
    }
    const def = JSON.parse(await readFile(opts.workflow, "utf8")) as Parameters<WorkflowEngine["run"]>[0];
    const engine = new WorkflowEngine({
      store: createBlobStore(opts.store),
      handlers: builtinHandlers(),
      maxRetries: opts.maxRetries,
      logger: opts.silent ? silentLogger : consoleLogger,
    });
    const report = await engine.run(def, {
      ...(opts.runId === undefined ? {} : { runId: opts.runId }),
      ...(opts.concurrency === undefined ? {} : { concurrency: opts.concurrency }),
    });
    process.stdout.write(formatReport(report));
    process.stdout.write("\n");
    return report.status === "succeeded" ? 0 : 1;
  } catch (err) {
    if (err instanceof WorkflowError || err instanceof BlobStoreError) {
      console.error(`${err.name} [${err.code}]: ${err.message}`);
      return 1;
    }
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

export { consoleLogger, silentLogger };

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  run(process.argv.slice(2)).then((code) => process.exit(code));
}
