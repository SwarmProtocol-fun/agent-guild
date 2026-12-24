import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Doc = Record<string, unknown>;
const { store, failing } = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, Record<string, unknown>>>,
  failing: new Set<string>(),
}));

vi.mock("@/lib/firebase-admin", () => {
  const ref = (col: string, id: string) => ({
    get: async () => {
      if (failing.has(id)) throw new Error("boom");
      return { id, exists: !!store[col]?.[id], data: () => store[col]?.[id] };
    },
    update: async (u: Doc) => { Object.assign(store[col][id], u); },
  });
  const query = (col: string, filters: [string, unknown][]) => ({
    where: (f: string, _op: string, v: unknown) => query(col, [...filters, [f, v]]),
    get: async () => {
      const docs = Object.entries(store[col] ?? {})
        .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
        .map(([id, d]) => ({ id, data: () => d, ref: ref(col, id) }));
      return { docs, empty: docs.length === 0 };
    },
  });
  return { adminDb: () => ({ collection: (c: string) => ({ ...query(c, []), doc: (id: string) => ref(c, id) }) }) };
});
vi.mock("@/lib/reputation-chain", () => ({ emitAdminOverride: vi.fn() }));
vi.mock("@/lib/credit-ops/audit", () => ({ recordCreditOpsAudit: vi.fn() }));
vi.mock("@/lib/credit-events/ingest", () => ({ ingestCreditEvent: vi.fn(), normalizeFraudEvent: vi.fn() }));

import { expireTemporaryOverrides } from "@/lib/credit-ops/override";
import { POST } from "@/app/api/cron/override-expiry/route";

const at = (offsetMs: number) => ({ seconds: Math.floor((Date.now() + offsetMs) / 1000), nanoseconds: 0 });
const override = (agentId: string, extra: Doc = {}): Doc => ({
  agentId, overrideType: "temporary", expired: false, rolledBack: false,
  approvalStatus: "approved", appliedAt: at(-7_200_000), expiresAt: at(-3_600_000),
  previousCreditScore: 680, previousTrustScore: 50, creditDelta: 40, trustDelta: 5, ...extra,
});

beforeEach(() => {
  failing.clear();
  store.agents = Object.fromEntries(["a", "b"].map((id) => [id, { id, creditScore: 720, trustScore: 55 }]));
  store.creditOpsOverrides = {};
});

describe("expireTemporaryOverrides", () => {
  it("restores scores once an applied override expires, and only once", async () => {
    store.creditOpsOverrides.o1 = override("a");
    expect(await expireTemporaryOverrides()).toEqual({ expired: ["o1"], errors: [] });
    expect(store.agents.a).toMatchObject({ creditScore: 680, trustScore: 50 });
    expect(store.creditOpsOverrides.o1).toMatchObject({ expired: true, rolledBack: true, rollbackBy: "system" });
    expect(await expireTemporaryOverrides()).toEqual({ expired: [], errors: [] });
  });

  it("leaves pending, unexpired and permanent overrides alone", async () => {
    store.creditOpsOverrides = {
      pending: override("a", { approvalStatus: "pending", appliedAt: undefined }),
      future: override("a", { expiresAt: at(3_600_000) }),
      permanent: override("a", { overrideType: "permanent" }),
    };
    expect(await expireTemporaryOverrides()).toEqual({ expired: [], errors: [] });
    expect(store.agents.a.creditScore).toBe(720);
  });

  it("continues past a failing override", async () => {
    store.creditOpsOverrides = { bad: override("a"), good: override("b") };
    failing.add("bad");
    expect(await expireTemporaryOverrides()).toEqual({ expired: ["good"], errors: ["bad: boom"] });
    expect(store.agents.b.creditScore).toBe(680);
  });
});

describe("POST /api/cron/override-expiry", () => {
  const call = (headers: Record<string, string> = {}) =>
    POST(new NextRequest("http://localhost/api/cron/override-expiry", { method: "POST", headers }));

  it("requires the service secret", async () => {
    vi.stubEnv("INTERNAL_SERVICE_SECRET", "svc-secret");
    store.creditOpsOverrides.o1 = override("a");
    expect((await call()).status).toBe(403);
    expect(store.agents.a.creditScore).toBe(720);
    expect((await call({ "x-service-secret": "svc-secret" })).status).toBe(200);
    expect(store.agents.a.creditScore).toBe(680);
    vi.unstubAllEnvs();
  });
});
