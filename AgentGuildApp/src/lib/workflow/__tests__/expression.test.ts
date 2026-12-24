import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/firebase-admin", () => ({ adminDb: vi.fn() }));
import { evaluateExpression } from "../expression";
import { evaluateFilter } from "../triggers";

const inputs = { status: "approved", n: 5, items: [{ id: "x" }], nested: { ok: true } };
const run = (e: string) => evaluateExpression(e, { inputs });

describe("evaluateExpression", () => {
  it.each<[string, unknown]>([
    ["inputs.status === 'approved'", true],
    ["inputs.status !== \"approved\"", false],
    ["inputs.n >= 5 && inputs.n < 6", true],
    ["inputs.n > 5 ? 'high' : 'low'", "low"],
    ["inputs.items[0].id", "x"],
    ["inputs['status']", "approved"],
    ["inputs.missing?.deep ?? 'none'", "none"],
    ["(1 + 2) * 3 - 4 / 2", 7],
    ["!inputs.nested.ok || inputs.n % 2 === 1", true],
  ])("%s", (expr, expected) => expect(run(expr)).toEqual(expected));

  it.each([
    "inputs.constructor.constructor('return process')()",
    "[].constructor",
    "inputs['__proto__']['constructor']",
    "process.env",
    "globalThis",
    "inputs.n = 6",
    "inputs.status.toString()",
    "(() => 1)()",
    "`${1}`",
    "1 +",
    "1; 2",
  ])("never reaches code or globals: %s", (expr) => {
    let value: unknown;
    try { value = run(expr); } catch { return; }
    expect(value).toBeUndefined();
  });

  it("refuses oversized and deeply nested input", () => {
    expect(() => run("1+".repeat(2000) + "1")).toThrow();
    expect(() => run("(".repeat(200) + "1" + ")".repeat(200))).toThrow();
  });
});

describe("evaluateFilter", () => {
  it("matches on the event, and a broken filter never fires", () => {
    expect(evaluateFilter("event.type === 'done'", { type: "done" })).toBe(true);
    expect(evaluateFilter("event.type === 'done'", { type: "x" })).toBe(false);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(evaluateFilter("event.constructor.constructor('return 1')()", {})).toBe(false);
  });
});
