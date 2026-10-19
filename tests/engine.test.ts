import { describe, test, expect } from "bun:test";
import { WorkflowEngine, builtinHandlers } from "../src/engine.js";
import type { EngineOptions } from "../src/engine.js";
import { MemoryBlobStore } from "../src/blob/memory.js";
import { WorkflowError } from "../src/errors.js";
import type { WorkflowDef, TaskContext } from "../src/types.js";

function makeEngine(handlers?: EngineOptions["handlers"], opts?: { maxRetries?: number }) {
  return new WorkflowEngine({
    store: new MemoryBlobStore(),
    handlers: handlers ?? builtinHandlers(),
    maxRetries: opts?.maxRetries ?? 2,
  });
}

describe("workflow engine", () => {
  test("runs a fan-out/fan-in pipeline and produces blob outputs", async () => {
    const engine = makeEngine();
    const wf: WorkflowDef = {
      name: "t",
      tasks: [
        { id: "a", handler: "echo", params: { text: "one\ntwo\n" } },
        { id: "b", handler: "upper", dependsOn: ["a"] },
        { id: "c", handler: "count", dependsOn: ["b"] },
      ],
    };
    const report = await engine.run(wf, { runId: "r1" });
    expect(report.status).toBe("succeeded");
    expect(report.tasks.map((t) => t.id)).toEqual(["a", "b", "c"]);
    const upper = report.tasks.find((t) => t.id === "b");
    expect(upper?.blobKey).toBe("runs/r1/b.bin");
    const count = report.tasks.find((t) => t.id === "c");
    expect(count?.result?.summary).toContain("2 lines");
    const blob = await engine.getOutput("runs/r1/b.bin");
    expect(new TextDecoder().decode(blob.data)).toBe("ONE\nTWO\n");
  });

  test("respects dependencies: a task never runs before its inputs", async () => {
    const order: string[] = [];
    const handlers = new Map<string, (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>>>([
      ["mark", async (ctx) => {
        order.push(ctx.taskId);
        return { seen: ctx.inputs.size };
      }],
    ]);
    const engine = makeEngine(handlers);
    const wf: WorkflowDef = {
      name: "t",
      tasks: [
        { id: "z", handler: "mark", dependsOn: ["y"] },
        { id: "y", handler: "mark", dependsOn: ["x"] },
        { id: "x", handler: "mark" },
      ],
    };
    await engine.run(wf);
    expect(order.indexOf("x")).toBeLessThan(order.indexOf("y"));
    expect(order.indexOf("y")).toBeLessThan(order.indexOf("z"));
  });

  test("inputs arrive keyed by producer task id", async () => {
    let observed: string[] = [];
    const handlers = new Map<string, (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>>>([
      ["probe", async (ctx) => {
        observed = [...ctx.inputs.keys()].sort();
        return { keys: observed };
      }],
    ]);
    const engine = makeEngine(handlers);
    await engine.run({
      name: "t",
      tasks: [
        { id: "a", handler: "noop" },
        { id: "b", handler: "noop" },
        { id: "c", handler: "probe", dependsOn: ["b", "a"] },
      ],
    });
    expect(observed).toEqual(["a", "b"]);
  });

  test("failed workflow surfaces the first failure and skips dependents", async () => {
    const handlers = new Map<string, (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>>>();
    handlers.set("root", async () => new TextEncoder().encode("data"));
    handlers.set("bad", async () => {
      throw new Error("intentional failure");
    });
    handlers.set("child", async () => ({ ok: true }));
    const engine = makeEngine(handlers, { maxRetries: 1 });
    const report = await engine.run({
      name: "t",
      tasks: [
        { id: "root", handler: "root" },
        { id: "bad", handler: "bad", dependsOn: ["root"] },
        { id: "child", handler: "child", dependsOn: ["bad"] },
        { id: "fine", handler: "root" },
      ],
    });
    expect(report.status).toBe("failed");
    expect(report.failure?.taskId).toBe("bad");
    expect(report.failure?.message).toContain("intentional failure");
    expect(report.failure?.attempts).toBe(2);
    const child = report.tasks.find((t) => t.id === "child");
    expect(child?.status).toBe("skipped");
    expect(child?.reason).toContain("bad");
    const fine = report.tasks.find((t) => t.id === "fine");
    expect(fine?.status).toBe("succeeded");
  });

  test("retries a flaky handler until success and records attempts", async () => {
    let calls = 0;
    const handlers = new Map<string, (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>>>();
    handlers.set("flaky", async () => {
      calls += 1;
      if (calls < 3) throw new Error("transient");
      return { ok: true };
    });
    const engine = makeEngine(handlers, { maxRetries: 5 });
    const report = await engine.run({ name: "t", tasks: [{ id: "t1", handler: "flaky" }] });
    expect(report.status).toBe("succeeded");
    expect(report.tasks[0]?.attempts).toBe(3);
    expect(calls).toBe(3);
  });

  test("exhausted retries fail the task with the last error", async () => {
    const handlers = new Map<string, (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>>>();
    handlers.set("dead", async () => {
      throw new Error("always fails");
    });
    const engine = makeEngine(handlers, { maxRetries: 1 });
    const report = await engine.run({ name: "t", tasks: [{ id: "t1", handler: "dead" }] });
    expect(report.status).toBe("failed");
    expect(report.tasks[0]?.attempts).toBe(2);
    expect(report.failure?.message).toContain("always fails");
  });

  test("onRetry hook observes transient failures", async () => {
    let calls = 0;
    let retriesSeen = 0;
    const handlers = new Map<string, (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>>>();
    handlers.set("flaky", async () => {
      calls += 1;
      if (calls < 2) throw new Error("boom");
      return { ok: true };
    });
    const engine = new WorkflowEngine({
      store: new MemoryBlobStore(),
      handlers,
      maxRetries: 3,
      onRetry: (taskId, attempt) => {
        retriesSeen += 1;
        expect(taskId).toBe("t1");
        expect(attempt).toBe(1);
      },
    });
    await engine.run({ name: "t", tasks: [{ id: "t1", handler: "flaky" }] });
    expect(retriesSeen).toBe(1);
  });

  test("unknown handler fails validation before any task runs", async () => {
    const engine = makeEngine();
    await expect(engine.run({ name: "t", tasks: [{ id: "t1", handler: "ghost" }] })).rejects.toThrow(/unknown handler/i);
  });

  test("cycle validation rejects impossible workflows", async () => {
    const engine = makeEngine();
    await expect(
      engine.run({ name: "t", tasks: [{ id: "a", handler: "noop", dependsOn: ["b"] }, { id: "b", handler: "noop", dependsOn: ["a"] }] }),
    ).rejects.toThrow(WorkflowError);
  });

  test("concurrency=1 executes strictly serially; higher concurrency fans out", async () => {
    let active = 0;
    let peak = 0;
    const handlers = new Map<string, (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>>>();
    handlers.set("wait", async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return { ok: true };
    });
    const wf: WorkflowDef = {
      name: "t",
      tasks: ["1", "2", "3", "4", "5"].map((id) => ({ id, handler: "wait" })),
    };
    await makeEngine(handlers, {}).run({ ...wf, tasks: wf.tasks }, { concurrency: 1 });
    expect(peak).toBe(1);
    peak = 0; active = 0;
    await makeEngine(handlers, {}).run(wf, { concurrency: 3 });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
  });

  test("outputs land in the store under runs/<runId>/<taskId>.bin", async () => {
    const store = new MemoryBlobStore();
    const engine = new WorkflowEngine({ store, handlers: builtinHandlers() });
    await engine.run(
      { name: "t", tasks: [{ id: "solo", handler: "echo", params: { text: "payload" } }] },
      { runId: "special-run" },
    );
    const listed = await store.list("runs/special-run/");
    expect(listed.map((m) => m.key)).toEqual(["runs/special-run/solo.bin"]);
  });

  test("concurrent runs with the same runId produce identical outputs", async () => {
    const store = new MemoryBlobStore();
    const engine = new WorkflowEngine({ store, handlers: builtinHandlers() });
    const wf: WorkflowDef = { name: "t", tasks: [{ id: "t1", handler: "echo", params: { text: "stable" } }] };
    await Promise.all([engine.run(wf, { runId: "same" }), engine.run(wf, { runId: "same" })]);
    const blob = await store.get("runs/same/t1.bin");
    expect(new TextDecoder().decode(blob.data)).toBe("stable");
  });
});
