export type WorkflowErrorCode =
  | "VALIDATION"
  | "HANDLER_NOT_FOUND"
  | "TASK_FAILED"
  | "ABORTED"
  | "NOT_FOUND"
  | "STORAGE"
  | "AUTH"
  | "CONFLICT"
  | "DUPLICATE_TASK"
  | "MISSING_DEPENDENCY"
  | "CYCLE";

export class WorkflowError extends Error {
  override readonly name = "WorkflowError";
  readonly code: WorkflowErrorCode;
  readonly retriable: boolean;
  override readonly cause?: unknown;

  constructor(
    code: WorkflowErrorCode,
    message: string,
    options?: { retriable?: boolean; cause?: unknown },
  ) {
    super(message);
    this.code = code;
    this.retriable = options?.retriable ?? false;
    this.cause = options?.cause;
  }
}

export type BlobErrorCode = "NOT_FOUND" | "IO_ERROR" | "INVALID_KEY";

export class BlobStoreError extends Error {
  override readonly name = "BlobStoreError";
  readonly code: BlobErrorCode;
  readonly key?: string;
  override readonly cause?: unknown;

  constructor(code: BlobErrorCode, message: string, key?: string, options?: { cause?: unknown }) {
    super(message);
    this.code = code;
    this.key = key;
    this.cause = options?.cause;
  }
}
