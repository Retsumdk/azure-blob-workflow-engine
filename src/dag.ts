import type { TaskDef } from "./types.js";
import { WorkflowError } from "./errors.js";

/**
 * Validates a task list: unique ids, dependencies that exist, no
 * self-dependencies, no cycles. Returns each task's dependency set.
 */
export function validateDag(tasks: readonly TaskDef[]): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  for (const task of tasks) {
    if (deps.has(task.id)) {
      throw new WorkflowError("VALIDATION", `duplicate task id: ${task.id}`);
    }
    deps.set(task.id, new Set(task.dependsOn ?? []));
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn ?? []) {
      if (dep === task.id) {
        throw new WorkflowError("VALIDATION", `task "${task.id}" depends on itself`);
      }
      if (!deps.has(dep)) {
        throw new WorkflowError("VALIDATION", `task "${task.id}" has an unknown dependency "${dep}"`);
      }
    }
  }
  detectCycle(deps);
  return deps;
}

/** Kahn-style cycle detection over a prebuilt dependency map. Throws on a cycle. */
export function detectCycle(deps: ReadonlyMap<string, ReadonlySet<string>>): void {
  const indegree = new Map<string, number>();
  for (const [id, set] of deps) indegree.set(id, set.size);
  const ready = [...deps.keys()].filter((id) => (indegree.get(id) ?? 0) === 0);
  const seen: string[] = [];
  while (ready.length > 0) {
    const id = ready.pop() as string;
    seen.push(id);
    for (const [candidate, set] of deps) {
      if (set.has(id)) {
        const next = (indegree.get(candidate) ?? 0) - 1;
        indegree.set(candidate, next);
        if (next === 0) ready.push(candidate);
      }
    }
  }
  if (seen.length < deps.size) {
    const remaining = [...deps.keys()].filter((id) => !seen.includes(id));
    throw new WorkflowError("VALIDATION", `dependency cycle detected involving: ${remaining.join(", ")}`);
  }
}

/** Flat execution order: every task appears after all of its dependencies. */
export function topologicalOrder(tasks: readonly TaskDef[]): string[] {
  const levels = topoSort(tasks);
  return levels.flat();
}

/** Dependency levels (waves). Tasks in a level are safe to run in parallel. */
export function topoSort(tasks: readonly TaskDef[]): string[][] {
  validateDag(tasks);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const remaining = new Set(byId.keys());
  const done = new Set<string>();
  const levels: string[][] = [];

  while (remaining.size > 0) {
    const level: string[] = [];
    for (const id of remaining) {
      const task = byId.get(id) as TaskDef;
      if ((task.dependsOn ?? []).every((d) => done.has(d))) level.push(id);
    }
    if (level.length === 0) {
      throw new WorkflowError("VALIDATION", "dependency cycle detected");
    }
    for (const id of level) {
      remaining.delete(id);
      done.add(id);
    }
    levels.push(level.sort());
  }
  return levels;
}
