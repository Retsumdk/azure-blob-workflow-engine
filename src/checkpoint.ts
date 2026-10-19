import type { BlobStore, TaskResult } from "./types.js";
import { BlobStoreError, WorkflowError } from "./errors.js";

export interface Checkpoint {
  readonly runId: string;
  readonly workflow: string;
  readonly startedAt: string;
  readonly tasks: Readonly<Record<string, TaskResult>>;
}

export function checkpointKey(runId: string): string {
  return `runs/${runId}/checkpoint.json`;
}

export function artifactKey(runId: string, taskId: string): string {
  return `runs/${runId}/artifacts/${taskId}`;
}

export async function saveCheckpoint(store: BlobStore, checkpoint: Checkpoint): Promise<void> {
  await store.put(checkpointKey(checkpoint.runId), new TextEncoder().encode(JSON.stringify(checkpoint)), {
    contentType: "application/json",
  });
}

export async function loadCheckpoint(store: BlobStore, runId: string): Promise<Checkpoint | undefined> {
  try {
    const { data } = await store.get(checkpointKey(runId));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(data));
    if (typeof parsed !== "object" || parsed === null) {
      throw new WorkflowError("VALIDATION", "checkpoint is not an object");
    }
    const cp = parsed as { runId?: unknown; workflow?: unknown; startedAt?: unknown; tasks?: unknown };
    if (typeof cp.runId !== "string" || typeof cp.workflow !== "string" || typeof cp.startedAt !== "string" || typeof cp.tasks !== "object" || cp.tasks === null) {
      throw new WorkflowError("VALIDATION", "checkpoint is missing required fields");
    }
    return parsed as Checkpoint;
  } catch (err) {
    if (err instanceof BlobStoreError && err.code === "NOT_FOUND") return undefined;
    throw err;
  }
}
