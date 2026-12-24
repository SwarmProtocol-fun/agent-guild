import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/firebase-admin", () => ({ adminDb: vi.fn() }));
import { nextAction } from "../executor";
import type { NodeRunState, WorkflowEdge, WorkflowNode } from "../types";

const node = (id: string, type = "transform", config: unknown = {}) => ({ id, label: id, type, config }) as unknown as WorkflowNode;
const st = (status: string, output?: unknown) => ({ nodeId: "", status, output, retriesUsed: 0 }) as unknown as NodeRunState;
const nodes = [node("start", "conditional", { expression: "", branches: { yes: "a", no: "b" } }), node("a"), node("b"), node("end")];
const edges: WorkflowEdge[] = [{ from: "start", to: "a" }, { from: "start", to: "b" }, { from: "a", to: "end" }, { from: "b", to: "end" }];
const next = (id: string, states: Record<string, NodeRunState>) => nextAction(id, nodes, edges, states);

describe("nextAction", () => {
  it("runs a first step straight away", () => expect(next("start", {})).toBe("run"));
  it("waits for a parent that is still running", () => expect(next("a", { start: st("running") })).toBeNull());
  it("follows only the branch the condition chose", () => {
    const states = { start: st("completed", { targetNodeId: "a" }) };
    expect(next("a", states)).toBe("run");
    expect(next("b", states)).toBe("skip-branch");
  });
  it("joins again after a skipped branch", () =>
    expect(next("end", { a: st("completed"), b: st("skipped") })).toBe("run"));
  it("skips steps after a failure", () =>
    expect(next("end", { a: st("failed"), b: st("completed") })).toBe("skip-failed"));
});
