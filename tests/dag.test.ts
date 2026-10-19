import { describe, test, expect } from "bun:test";
import { topologicalOrder, validateDag, topoSort } from "../src/dag.js";
import { WorkflowError } from "../src/errors.js";
import type { TaskDef } from "../src/types.js";

const tasks = (...ids: string[]): TaskDef[] => ids.map((id) => ({ id, handler: "noop" }));

describe("validateDag", () => {
  test("accepts a valid dag and returns dependency counts", () => {
    const deps = validateDag([
      { id: "a", handler: "h" },
      { id: "b", handler: "h", dependsOn: ["a"] },
      { id: "c", handler: "h", dependsOn: ["a"] },
      { id: "d", handler: "h", dependsOn: ["b", "c"] },
    ]);
    expect(deps.get("d")).toEqual(new Set(["b", "c"]));
  });

  test("rejects duplicate task ids", () => {
    expect(() => validateDag(tasks("a", "a"))).toThrow(/duplicate task id/i);
  });

  test("rejects references to unknown tasks", () => {
    expect(() => validateDag([{ id: "a", handler: "h", dependsOn: ["ghost"] }])).toThrow(/unknown dependency/i);
  });

  test("rejects self-dependency", () => {
    expect(() => validateDag([{ id: "a", handler: "h", dependsOn: ["a"] }])).toThrow(/itself/i);
  });

  test("rejects a cycle", () => {
    const cyclic: TaskDef[] = [
      { id: "a", handler: "h", dependsOn: ["c"] },
      { id: "b", handler: "h", dependsOn: ["a"] },
      { id: "c", handler: "h", dependsOn: ["b"] },
    ];
    expect(() => validateDag(cyclic)).toThrow(WorkflowError);
    try {
      validateDag(cyclic);
    } catch (err) {
      expect((err as WorkflowError).code).toBe("VALIDATION");
    }
  });
});

describe("topologicalOrder", () => {
  test("emits an order in which every task follows its dependencies", () => {
    const order = topologicalOrder([
      { id: "root", handler: "h" },
      { id: "mid", handler: "h", dependsOn: ["root"] },
      { id: "leaf", handler: "h", dependsOn: ["mid"] },
    ]);
    expect(order).toEqual(["root", "mid", "leaf"]);
  });

  test("parallel branches are independent", () => {
    const order = topologicalOrder([
      { id: "root", handler: "h" },
      { id: "x", handler: "h", dependsOn: ["root"] },
      { id: "y", handler: "h", dependsOn: ["root"] },
    ]);
    expect(order[0]).toBe("root");
    expect(order.slice(1).sort()).toEqual(["x", "y"]);
  });
});

describe("topoSort (levels)", () => {
  test("diamond splits into two levels", () => {
    const levels = topoSort([
      { id: "a", handler: "h" },
      { id: "b", handler: "h", dependsOn: ["a"] },
      { id: "c", handler: "h", dependsOn: ["a"] },
      { id: "d", handler: "h", dependsOn: ["b", "c"] },
    ]);
    expect(levels).toEqual([["a"], ["b", "c"], ["d"]]);
  });

  test("deep chains come out one level at a time", () => {
    const levels = topoSort(tasks("n1", "n2", "n3").map((t, i) => (i === 0 ? t : { ...t, dependsOn: [`n${i}`] })));
    expect(levels.map((l) => l[0])).toEqual(["n1", "n2", "n3"]);
  });
});
