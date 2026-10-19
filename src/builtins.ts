import type { TaskHandler, TaskRegistry } from "./types.js";
import { WorkflowError } from "./errors.js";

const TRANSFORM_OPS = ["uppercase", "lowercase", "trim", "strip-empty-lines"] as const;
export type TransformOp = (typeof TRANSFORM_OPS)[number];

function requireString(params: Readonly<Record<string, unknown>>, name: string): string {
  const value = params[name];
  if (typeof value !== "string") {
    throw new WorkflowError("VALIDATION", `param ${name} is required and must be a string`);
  }
  return value;
}

function firstInput(inputs: ReadonlyMap<string, { data: Uint8Array }>): Uint8Array {
  const input = inputs.values().next();
  if (input.done) {
    throw new WorkflowError("VALIDATION", "task requires exactly one upstream input");
  }
  return input.value.data;
}

function concatInputs(inputsData: readonly Uint8Array[]): Uint8Array {
  const total = inputsData.reduce((n, d) => n + d.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const d of inputsData) {
    out.set(d, offset);
    offset += d.length;
  }
  return out;
}

export function transformBytes(op: TransformOp, data: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(data);
  let out: string;
  switch (op) {
    case "uppercase":
      out = text.toUpperCase();
      break;
    case "lowercase":
      out = text.toLowerCase();
      break;
    case "trim":
      out = text.trim();
      break;
    case "strip-empty-lines":
      out = text
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .join("\n");
      break;
  }
  return new TextEncoder().encode(out);
}

export function filterLines(data: Uint8Array, minLength: number, skipEmpty: boolean): Uint8Array {
  const text = new TextDecoder().decode(data);
  const lines = text.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (skipEmpty && trimmed.length === 0) return false;
    return trimmed.length >= minLength;
  });
  return new TextEncoder().encode(lines.join("\n"));
}

export function textStats(data: Uint8Array): { bytes: number; chars: number; lines: number; words: number } {
  const text = new TextDecoder().decode(data);
  const nonEmptyLines = text.length === 0 ? 0 : text.split("\n").filter((line, i, lines) => !(i === lines.length - 1 && line.length === 0) && line.trim().length > 0).length;
  return {
    bytes: data.length,
    chars: [...text].length,
    lines: nonEmptyLines,
    words: text.split(/\s+/).filter((w) => w.length > 0).length,
  };
}

/**
 * Built-in task handlers keyed by handler name. Handlers return either raw
 * bytes (persisted as application/octet-stream) or a plain record (persisted
 * as application/json and attached to the task result).
 */
export function builtinHandlers(): TaskRegistry {
  const read: TaskHandler = async (ctx) => {
    const key = requireString(ctx.params, "key");
    return (await ctx.store.get(key)).data;
  };

  const write: TaskHandler = async (ctx) => {
    const key = requireString(ctx.params, "key");
    const data = concatInputs([...ctx.inputs.values()].map((o) => o.data));
    const contentType = typeof ctx.params.contentType === "string" ? ctx.params.contentType : undefined;
    await ctx.store.put(key, data, contentType === undefined ? undefined : { contentType });
    return data;
  };

  const copy: TaskHandler = async (ctx) => {
    const from = requireString(ctx.params, "from");
    const to = requireString(ctx.params, "to");
    const blob = await ctx.store.get(from);
    await ctx.store.put(to, blob.data, { contentType: blob.meta.contentType });
    return blob.data;
  };

  const transform: TaskHandler = async (ctx) => {
    const op = requireString(ctx.params, "op");
    if (!(TRANSFORM_OPS as readonly string[]).includes(op)) {
      throw new WorkflowError("VALIDATION", `unknown transform op: ${op}`);
    }
    return transformBytes(op as TransformOp, firstInput(ctx.inputs));
  };

  const lines: TaskHandler = async (ctx) => {
    const minLength = typeof ctx.params.minLength === "number" ? ctx.params.minLength : 0;
    const skipEmpty = ctx.params.skipEmpty !== false;
    return filterLines(firstInput(ctx.inputs), minLength, skipEmpty);
  };

  const replace: TaskHandler = async (ctx) => {
    const find = requireString(ctx.params, "find");
    const replacement = typeof ctx.params.replace === "string" ? ctx.params.replace : "";
    const literal = ctx.params.literal !== false;
    const text = new TextDecoder().decode(firstInput(ctx.inputs));
    const out = literal ? text.split(find).join(replacement) : text.replace(new RegExp(find, "g"), replacement);
    return new TextEncoder().encode(out);
  };

  const count: TaskHandler = async (ctx) => {
    const stats = textStats(concatInputs([...ctx.inputs.values()].map((o) => o.data)));
    return {
      summary: `${stats.bytes} bytes, ${stats.lines} lines, ${stats.words} words`,
      ...stats,
    };
  };

  const join: TaskHandler = async (ctx) => {
    const separator = typeof ctx.params.separator === "string" ? ctx.params.separator : "\n";
    const parts = [...ctx.inputs.values()].map((o) => o.data);
    if (parts.length === 0) {
      throw new WorkflowError("VALIDATION", "join requires at least one input");
    }
    const withSep: Uint8Array[] = [];
    parts.forEach((p, i) => {
      if (i > 0) withSep.push(new TextEncoder().encode(separator));
      withSep.push(p);
    });
    return concatInputs(withSep);
  };

  const echo: TaskHandler = async (ctx) => new TextEncoder().encode(requireString(ctx.params, "text"));

  const upper: TaskHandler = async (ctx) => transformBytes("uppercase", firstInput(ctx.inputs));

  const noop: TaskHandler = async () => new Uint8Array(0);

  return { echo, noop, upper, read, write, copy, transform, lines, replace, count, join };
}
