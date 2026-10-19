export type WorkflowDef = {
  name: string;
  tasks: readonly TaskDef[];
};

export type TaskDef = {
  id: string;
  handler: string;
  params?: Readonly<Record<string, unknown>>;
  dependsOn?: readonly string[];
  maxAttempts?: number;
};

export type BlobMeta = {
  key: string;
  size: number;
  contentType: string;
  etag: string;
  lastModified: string;
};

export type BlobContents = {
  data: Uint8Array;
  meta: BlobMeta;
};

export type PutOptions = {
  contentType?: string;
  metadata?: Readonly<Record<string, string>>;
};

export interface BlobStore {
  put(key: string, data: Uint8Array, opts?: PutOptions): Promise<BlobMeta>;
  get(key: string): Promise<BlobContents>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<boolean>;
  list(prefix?: string): Promise<BlobMeta[]>;
}

export interface Logger {
  info(message: string): void;
  error(message: string): void;
}

export interface TaskContext {
  readonly taskId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly params: Readonly<Record<string, unknown>>;
  /** Upstream task outputs keyed by upstream task id. */
  readonly inputs: ReadonlyMap<string, BlobContents>;
  readonly store: BlobStore;
  readonly logger: Logger;
}

export type TaskHandler = (ctx: TaskContext) => Promise<Uint8Array | Record<string, unknown>> | Uint8Array | Record<string, unknown>;

export type TaskRegistry = Record<string, TaskHandler>;

export type TaskStatus = "succeeded" | "failed" | "skipped";

export type TaskResult = {
  id: string;
  handler: string;
  status: TaskStatus;
  attempts: number;
  durationMs: number;
  blobKey?: string;
  result?: Record<string, unknown>;
  reason?: string;
};

export type RunStatus = "succeeded" | "failed";

export type RunReport = {
  runId: string;
  workflow: string;
  status: RunStatus;
  startedAt: number;
  finishedAt: number;
  durationMs?: number;
  tasks: readonly TaskResult[];
  failure?: { taskId: string; attempts: number; message: string };
};
