import { describe, test, expect } from "bun:test";
import { MemoryBlobStore } from "../src/blob/memory.js";
import { saveCheckpoint, loadCheckpoint, checkpointKey, artifactKey } from "../src/checkpoint.js";
import type { Checkpoint } from "../src/checkpoint.js";

function sampleCheckpoint(): Checkpoint {
  return {
    runId: "r-42",
    workflow: "nightly-etl",
    startedAt: "2026-10-19T00:00:00.000Z",
    tasks: {
      extract: { id: "extract", handler: "read", status: "succeeded", attempts: 1, durationMs: 12, blobKey: "runs/r-42/extract.bin" },
      transform: { id: "transform", handler: "transform", status: "skipped", attempts: 0, durationMs: 0, reason: "upstream task extract failed" },
    },
  };
}

describe("checkpoint persistence", () => {
  test("key helpers follow the runs/ layout", () => {
    expect(checkpointKey("r-42")).toBe("runs/r-42/checkpoint.json");
    expect(artifactKey("r-42", "extract")).toBe("runs/r-42/artifacts/extract");
  });

  test("save + load round-trips through any BlobStore", async () => {
    const store = new MemoryBlobStore();
    const cp = sampleCheckpoint();
    await saveCheckpoint(store, cp);
    const loaded = await loadCheckpoint(store, "r-42");
    expect(loaded).toEqual(cp);
  });

  test("loading a run with no checkpoint returns undefined", async () => {
    const store = new MemoryBlobStore();
    expect(await loadCheckpoint(store, "never-ran")).toBeUndefined();
  });

  test("a structurally invalid checkpoint is rejected", async () => {
    const store = new MemoryBlobStore();
    await store.put("runs/bad/checkpoint.json", new TextEncoder().encode(JSON.stringify({ runId: "bad" })));
    await expect(loadCheckpoint(store, "bad")).rejects.toThrow(/missing required fields/);
  });
});
