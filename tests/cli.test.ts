import { describe, test, expect } from "bun:test";
import { renderWorkflowJson, parseParams, formatReport, parseRunOptions } from "../src/cli.js";
import type { RunReport } from "../src/types.js";

describe("parseParams", () => {
  test("parses valid JSON params", () => {
    expect(parseParams('{"text":"hi"}')).toEqual({ text: "hi" });
  });
  test("returns empty params for empty string", () => {
    expect(parseParams("")).toEqual({});
  });
  test("rejects malformed params", () => {
    expect(() => parseParams("{bad")).toThrow(/invalid --params/i);
  });
  test("rejects non-object params", () => {
    expect(() => parseParams("[1,2]")).toThrow(/JSON object/i);
  });
});

describe("parseRunOptions", () => {
  test("reads concurrency, maxRetries and runId", () => {
    const o = parseRunOptions({ concurrency: "4", "max-retries": "9", "run-id": "abc" });
    expect(o).toEqual({ concurrency: 4, maxRetries: 9, runId: "abc" });
  });
  test("falls back to defaults", () => {
    expect(parseRunOptions({})).toEqual({ concurrency: 4, maxRetries: 2 });
  });
  test("rejects invalid numbers", () => {
    expect(() => parseRunOptions({ concurrency: "0" })).toThrow(/positive integer/i);
    expect(() => parseRunOptions({ "max-retries": "-1" })).toThrow(/positive integer/i);
  });
});

describe("renderWorkflowJson", () => {
  test("round-trips a workflow definition", () => {
    const wf = { name: "demo", tasks: [{ id: "a", handler: "echo", params: { text: "x" } }] };
    const out = renderWorkflowJson(wf);
    expect(JSON.parse(out)).toEqual(wf);
  });
  test("pretty prints by default", () => {
    const out = renderWorkflowJson({ name: "t", tasks: [] });
    expect(out).toContain("\n");
  });
});

describe("formatReport", () => {
  test("renders a succeeded run with task lines", () => {
    const report: RunReport = {
      runId: "r-1",
      workflow: "demo",
      startedAt: 1000,
      finishedAt: 4000,
      status: "succeeded",
      tasks: [
        { id: "a", handler: "echo", status: "succeeded", attempts: 1, durationMs: 10, blobKey: "runs/r-1/a.bin" },
        { id: "b", handler: "count", status: "succeeded", attempts: 1, durationMs: 5 },
      ],
    };
    const lines = formatReport(report).split("\n");
    expect(lines[0]).toContain("succeeded");
    expect(lines[0]).toContain("demo");
    expect(lines[0]).toContain("3000ms");
    expect(lines.join("\n")).toContain("✓ a");
    expect(lines.join("\n")).toContain("✓ b");
  });

  test("renders a failed run with the failure reason", () => {
    const report: RunReport = {
      runId: "r-2",
      workflow: "demo",
      startedAt: 0,
      finishedAt: 10,
      status: "failed",
      failure: { taskId: "a", attempts: 3, message: "disk on fire" },
      tasks: [{ id: "a", handler: "echo", status: "failed", attempts: 3, durationMs: 10, reason: "disk on fire" }],
    };
    const out = formatReport(report);
    expect(out).toContain("failed");
    expect(out).toContain("✗ a");
    expect(out).toContain("disk on fire");
  });
});
