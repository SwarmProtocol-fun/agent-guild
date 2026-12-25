import { describe, expect, it } from "vitest";
import { planBackfill, USAGE } from "../../../../scripts/backfill-mod-installs.mjs";
import { SKILL_REGISTRY } from "@/lib/skills";

describe("mod install backfill", () => {
  it("adds one install per org and mod, finding the org through the agent when needed", () => {
    const plan = planBackfill({
      usage: [
        { modId: "ethereum", orgId: "o1" }, { modId: "ethereum", orgId: "o1" },
        { modId: "opengym", agentId: "a2" }, { modId: "opengym", agentId: "gone" },
        { modId: "ethereum", orgId: "deleted-org" }, { modId: "ethereum", orgId: "o3" },
      ],
      agentOrgs: new Map([["a2", "o2"]]),
      orgIds: new Set(["o1", "o2", "o3"]),
      installed: new Set(["o3|ethereum"]),
    });
    expect(plan).toEqual([{ orgId: "o1", modId: "ethereum" }, { orgId: "o2", modId: "opengym" }]);
  });
  it("covers every gated mod that stores data", () => {
    const gated = SKILL_REGISTRY.filter((s) => s.type === "mod").map((s) => s.id).filter((id) => id !== "tagem-wallet" && id !== "crypto-wallet");
    expect(Object.keys(USAGE).sort()).toEqual(gated.sort());
  });
});
