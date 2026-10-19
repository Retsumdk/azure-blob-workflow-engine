import type {
  BlobContents,
  BlobStore,
  Logger,
  RunReport,
  RunStatus,
  TaskContext,
  TaskDef,
  TaskHandler,
  TaskRegistry,
  TaskResult,
  WorkflowDef,
} from "./types.js";
import { WorkflowError } from "./errors.js";
import { consoleLogger, silentLogger } from "./logger.js";
import { topoSort, validateDag } from "./dag.js";
import { builtinHandlers } from "./builtins.js";
import { MemoryBlobStore } from "./blob/memory.js";

/** Handler sources the engine accepts: a registry object or a Map. */
export type HandlersSource = TaskRegistry | Map<string, TaskHandler>;

function toHandlerMap(source: HandlersSource | undefined): Map<string, TaskHandler> {
  if (source === undefined) return new Map();
  return source instanceof Map ? source : new Map(Object.entries(source));
}

function encode(value: Uint8Array | Record<string, unknown>): Uint8Array {
  if (value instanceof Uint8Array) return value;
  return new TextEncoder().encode(JSON.stringify(value));
}

function isRecord(value: Uint8Array | Record<string, unknown>): value is Record<string, unknown> {
  return !(value instanceof Uint8Array);
}

/**
 * Workflow engine: executes a WorkflowDef as dependency levels against a
 * BlobStore. Every task output is persisted under runs/<runId>/<taskId>.bin,
 * downstream tasks read their inputs from those blobs, retries are capped by
 * maxRetries, and tasks downstream of a failure are skipped.
 */
/** Options for constructing a WorkflowEngine. */
export interface EngineOptions {
  readonly store?: BlobStore;
  readonly handlers?: HandlersSource;
  readonly maxRetries?: number;
  readonly logger?: Logger | "silent";
  readonly onRetry?: (taskId: string, attempt: number) => void;
}

/** Options for a single engine.run() call. */
export interface RunOptions {
  readonly runId?: string;
  readonly concurrency?: number;
}

export class WorkflowEngine {
  readonly store: BlobStore;
  readonly handlers: Map<string, TaskHandler>;
  readonly maxRetries: number;
  readonly logger: Logger;
  readonly onRetry: ((taskId: string, attempt: number) => void) | undefined;

  constructor(opts: EngineOptions) {
    this.store = opts.store ?? new MemoryBlobStore();
    // Built-ins are always available as a fallback; explicit handlers override them.
    this.handlers = new Map<string, TaskHandler>([
      ...toHandlerMap(builtinHandlers()),
      ...toHandlerMap(opts.handlers),
    ]);
    this.maxRetries = Math.max(0, opts.maxRetries ?? 2);
    this.logger = opts.logger === "silent" ? silentLogger : (opts.logger ?? consoleLogger);
    this.onRetry = opts.onRetry;
  }

  /**
   * Runs a workflow definition. runId defaults to a timestamp-based id.
   * concurrency (default 4) bounds how many tasks of one level run at once.
   */
  async run(def: WorkflowDef, opts?: { runId?: string; concurrency?: number }): Promise<RunReport> {
    for (const task of def.tasks) {
      if (!this.handlers.has(task.handler)) {
        throw new WorkflowError("HANDLER_NOT_FOUND", `unknown handler "${task.handler}" (task "${task.id}")`);
      }
    }
    const deps = validateDag(def.tasks);
    const levels = topoSort(def.tasks);

    const runId = opts?.runId ?? `run-${Date.now().toString(36)}`;
    const concurrency = Math.max(1, opts?.concurrency ?? 4);
    const startedAt = Date.now();
    const results = new Map<string, TaskResult>();
    let runStatus: RunStatus = "succeeded";
    let failure: RunReport["failure"] | undefined;

    for (const level of levels) {
      const ready: TaskDef[] = [];
      for (const id of level) {
        const task = def.tasks.find((t) => t.id === id) as TaskDef;
        const failedUpstream = [...(deps.get(id) ?? [])].filter((d) => results.get(d)?.status !== "succeeded");
        if (failedUpstream.length > 0) {
          const reasons = failedUpstream.map((d) => {
            const r = results.get(d);
            return r?.status === "skipped" ? `upstream task "${d}" was skipped` : `upstream task "${d}" failed`;
          });
          results.set(id, {
            id,
            handler: task.handler,
            status: "skipped",
            attempts: 0,
            durationMs: 0,
            reason: reasons.join("; "),
          });
          this.logger.error(`Task "${id}" skipped: ${reasons.join("; ")}`);
          continue;
        }
        ready.push(task);
      }

      const queue = [...ready];
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        for (let task = queue.shift(); task !== undefined; task = queue.shift()) {
          const result = await this.runWithRetries(task, runId);
          results.set(task.id, result);
          if (result.status === "failed") {
            runStatus = "failed";
            failure ??= { taskId: task.id, attempts: result.attempts, message: result.reason ?? "task failed" };
          }
        }
      });
      await Promise.all(workers);
    }

    const finishedAt = Date.now();
    return {
      runId,
      workflow: def.name,
      status: runStatus,
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      tasks: def.tasks.map((t) => results.get(t.id) as TaskResult),
      failure,
    };
  }

  /** Fetches a persisted task output (or any blob) from the store. */
  async getOutput(key: string): Promise<BlobContents> {
    return this.store.get(key);
  }

  private async runWithRetries(task: TaskDef, runId: string): Promise<TaskResult> {
    const upstream = [...(task.dependsOn ?? [])];
    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
      const t0 = Date.now();
      try {
        const inputs = new Map<string, BlobContents>();
        for (const dep of upstream) {
          inputs.set(dep, await this.store.get(`runs/${runId}/${dep}.bin`));
        }
        const handler = this.handlers.get(task.handler) as TaskHandler;
        const ctx: TaskContext = {
          taskId: task.id,
          runId,
          attempt,
          params: task.params ?? {},
          inputs,
          store: this.store,
          logger: this.logger,
        };
        const value = await handler(ctx);
        const blobKey = `runs/${runId}/${task.id}.bin`;
        await this.store.put(blobKey, encode(value), {
          contentType: isRecord(value) ? "application/json" : "application/octet-stream",
        });
        this.logger.info(`Task "${task.id}" succeeded (attempt ${attempt})`);
        const result: TaskResult = {
          id: task.id,
          handler: task.handler,
          status: "succeeded",
          attempts: attempt,
          durationMs: Date.now() - t0,
          blobKey,
        };
        if (isRecord(value)) result.result = value;
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(`Task "${task.id}" attempt ${attempt} failed: ${message}`);
        if (attempt <= this.maxRetries) {
          this.onRetry?.(task.id, attempt);
          continue;
        }
        return {
          id: task.id,
          handler: task.handler,
          status: "failed",
          attempts: attempt,
          durationMs: Date.now() - t0,
          reason: message,
        };
      }
    }
    // Unreachable: the loop returns after the final attempt.
    throw new WorkflowError("TASK_FAILED", `task "${task.id}" exhausted its retries`);
  }
}

export { builtinHandlers } from "./builtins.js";
