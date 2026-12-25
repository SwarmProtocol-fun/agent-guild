import { describe, it, expect, beforeEach, vi } from "vitest";

const m = vi.hoisted(() => ({ validateSession: vi.fn(), createCustomToken: vi.fn() }));
vi.mock("@/lib/session", () => ({ validateSession: m.validateSession }));
vi.mock("@/lib/firebase-admin", () => ({
  adminAuth: () => ({ createCustomToken: m.createCustomToken }),
}));

import { POST } from "../route";

describe("POST /api/auth/firebase-token", () => {
  beforeEach(() => {
    m.validateSession.mockReset();
    m.createCustomToken.mockReset().mockResolvedValue("fb-token");
  });

  it("refuses without a valid session", async () => {
    m.validateSession.mockResolvedValue(null);
    expect((await POST()).status).toBe(401);
    expect(m.createCustomToken).not.toHaveBeenCalled();
  });

  it("mints for the session's own wallet and role", async () => {
    m.validateSession.mockResolvedValue({ sub: "0x52908400098527886E0F7030069857D2E4169EE7", role: "org_admin", sid: "s" });
    const res = await POST();
    expect(await res.json()).toEqual({ firebaseToken: "fb-token" });
    expect(m.createCustomToken).toHaveBeenCalledWith("0x52908400098527886e0f7030069857d2e4169ee7", { role: "org_admin" });
  });

  it("keeps a Solana address exact-case", async () => {
    const sol = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    m.validateSession.mockResolvedValue({ sub: sol, role: "operator", sid: "s" });
    await POST();
    expect(m.createCustomToken).toHaveBeenCalledWith(sol, { role: "operator" });
  });
});
