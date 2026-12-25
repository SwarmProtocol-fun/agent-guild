import { describe, it, expect, vi } from "vitest";

const m = vi.hoisted(() => ({ validateSession: vi.fn() }));
vi.mock("@/lib/session", () => ({ validateSession: m.validateSession }));

import { GET } from "../route";

describe("GET /api/auth/session", () => {
  it("reports signed out without a session", async () => {
    m.validateSession.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: false });
  });

  it("returns 503, not signed out, when the check itself fails", async () => {
    m.validateSession.mockRejectedValue(new Error("firestore down"));
    expect((await GET()).status).toBe(503);
  });
});
