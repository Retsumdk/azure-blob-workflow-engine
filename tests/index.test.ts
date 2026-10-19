import { describe, test, expect } from "bun:test";

describe("public API surface", () => {
  test("module loads with the documented exports", async () => {
    const m = await import("../src/index.js");
    expect(typeof m.WorkflowEngine).toBe("function");
    expect(typeof m.builtinHandlers).toBe("function");
    expect(typeof m.createBlobStore).toBe("function");
    expect(typeof m.saveCheckpoint).toBe("function");
    expect(typeof m.WorkflowError).toBe("function");
  });

  test("end-to-end smoke through the public entry", async () => {
    const { WorkflowEngine, builtinHandlers, MemoryBlobStore } = await import("../src/index.js");
    const engine = new WorkflowEngine({
      store: new MemoryBlobStore(),
      handlers: builtinHandlers(),
    });
    const report = await engine.run(
      { name: "smoke", tasks: [{ id: "t", handler: "echo", params: { text: "ok" } }] },
      { runId: "smoke-1" },
    );
    expect(report.status).toBe("succeeded");
    expect(report.tasks[0]?.blobKey).toBe("runs/smoke-1/t.bin");
  });
});
