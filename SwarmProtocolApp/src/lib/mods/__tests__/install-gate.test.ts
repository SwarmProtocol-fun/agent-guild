import { beforeEach, describe, expect, it, vi } from "vitest";

const getModInstallStatus = vi.fn();
const getOrganizationsByWalletAdmin = vi.fn();
vi.mock("@/lib/firestore-admin", () => ({ getModInstallStatus, getOrganizationsByWalletAdmin }));

const on = { installed: true, enabled: true };
const off = { installed: false, enabled: false };
const user = { address: "0x1", role: "operator" as const };

describe("bundled mod install gate", () => {
  let callerHasMod: typeof import("../install-gate").callerHasMod;
  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    ({ callerHasMod } = await import("../install-gate"));
  });

  it("checks the agent's own org", async () => {
    getModInstallStatus.mockResolvedValueOnce(off).mockResolvedValueOnce(on);
    const agent = { agentId: "a", orgId: "o1" };
    expect(await callerHasMod("ethereum", null, agent)).toBe(false);
    expect(await callerHasMod("ethereum", null, agent)).toBe(true);
    expect(getModInstallStatus).toHaveBeenCalledWith("o1", "mod-ethereum");
  });
  it("lets a person in when any of their orgs has it switched on", async () => {
    getOrganizationsByWalletAdmin.mockResolvedValue([{ id: "o1" }, { id: "o2" }]);
    getModInstallStatus.mockImplementation(async (org: string) => (org === "o2" ? on : { installed: true, enabled: false }));
    expect(await callerHasMod("ethereum", user, null)).toBe(true);
    getModInstallStatus.mockResolvedValue({ installed: true, enabled: false });
    expect(await callerHasMod("polymarket-trading", user, null)).toBe(false);
  });
  it("leaves mods without a Market listing open", async () => {
    expect(await callerHasMod("operator-private-mod", user, null)).toBe(true);
    expect(getModInstallStatus).not.toHaveBeenCalled();
  });
});

describe("Market registry", () => {
  it("shows the version each bundled mod really is", async () => {
    const { SKILL_REGISTRY } = await import("@/lib/skills");
    const { MOD_MANIFESTS } = await import("../generated/manifests");
    for (const m of MOD_MANIFESTS) {
      const listed = SKILL_REGISTRY.find((s) => s.id === m.id);
      if (listed) expect(`${m.id} ${listed.version}`).toBe(`${m.id} ${m.version}`);
    }
  });
});
