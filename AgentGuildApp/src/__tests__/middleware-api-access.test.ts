// @vitest-environment node
/** /api is closed by default: no session and no credential of its own means 401. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

vi.mock("@/lib/session-revocation", () => ({ isSessionRevoked: async () => false }));
beforeAll(() => { process.env.SESSION_SECRET = "x".repeat(32); });

async function status(path: string, headers: Record<string, string> = {}) {
  const { middleware } = await import("../middleware");
  return (await middleware(new NextRequest(`https://agent-guild.com${path}`, { headers }))).status;
}

describe("middleware API access", () => {
  it.each(["/api/gateways", "/api/summaries?orgId=o", "/api/webhooksx", "/api/authx", "/api/admin/risk/dashboard"])(
    "401 without a session: %s", async (p) => expect(await status(p)).toBe(401));

  it.each(["/api/health", "/api/v1/gigs", "/api/nft/agent/0x1", "/api/auth/payload", "/api/workflows/webhook/p1", "/api/mods", "/api/compute/templates"])(
    "public or self-authenticating: %s", async (p) => expect(await status(p)).toBe(200));

  it("lets a request with its own credential reach the handler", async () => {
    expect(await status("/api/gateway/reap", { "x-service-secret": "s" })).toBe(200);
    expect(await status("/api/gateways/g1/metrics?agent=a&ts=1&sig=s")).toBe(200);
  });

  it("runs on API paths that look like image files", async () => {
    const { config } = await import("../middleware");
    for (const url of ["/api/admin/credit-policy/org/evil.png", "/api/jobs/x.svg", "/api/health"]) {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(true);
    }
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: "/logo.png" })).toBe(false);
  });
});
