// @vitest-environment node
/** Routes that read or change an org's data must reject a signed-in user from another org. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Doc = Record<string, unknown>;
const { store } = vi.hoisted(() => ({ store: {} as Record<string, Record<string, Record<string, unknown>>> }));

vi.mock("@/lib/firebase-admin", () => {
  const ref = (col: string, id: string) => ({
    id, col,
    get: async () => ({ id, exists: !!store[col]?.[id], data: () => store[col]?.[id] }),
    set: async (d: Doc) => { (store[col] ??= {})[id] = d; },
    update: async (d: Doc) => { Object.assign(store[col][id], d); },
  });
  type Ref = ReturnType<typeof ref>;
  const query = (): Record<string, unknown> => ({
    where: () => query(), orderBy: () => query(), limit: () => query(),
    get: async () => ({ docs: [], empty: true, size: 0 }),
  });
  let n = 0;
  const db = {
    collection: (c: string) => ({ ...query(), doc: (id?: string) => ref(c, id ?? `auto${++n}`) }),
    getAll: async (...refs: Ref[]) => Promise.all(refs.map((r) => r.get())),
    runTransaction: async (fn: (t: unknown) => unknown) => fn({
      get: (r: Ref) => r.get(),
      update: (r: Ref, d: Doc) => r.update(d),
      create: (r: Ref, d: Doc) => r.set(d),
    }),
  };
  return { adminDb: () => db };
});

const chain = vi.hoisted(() => ({ result: { verified: true } as { verified: boolean; error?: string } }));
vi.mock("@/lib/marketplace-payment-verify", async (orig) => ({ ...(await orig<object>()), verifyPaymentTx: async () => chain.result }));

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const call = (path: string, wallet: string | null, body?: unknown) =>
  new NextRequest(`https://x${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: wallet ? { "x-wallet-address": wallet } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) }) as never;

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, {
    organizations: { org: { ownerAddress: ME, members: [ME] }, seller: { ownerAddress: OTHER, members: [OTHER] } },
    agents: { ag: { orgId: "org" } },
    gateways: { gw: { orgId: "org" } },
    kanbanTasks: { t: { orgId: "org" } },
    vitalAlerts: { al: { orgId: "org" } },
    computeComputers: { c: { orgId: "org", workspaceId: "w" } },
    computeWorkspaces: { w: { orgId: "org" } },
  });
});

const cases: [string, string, "GET" | "POST", string, Record<string, string>, unknown?][] = [
  ["summaries", "@/app/api/summaries/route", "GET", "/api/summaries?orgId=org", {}],
  ["gateways", "@/app/api/gateways/route", "GET", "/api/gateways?orgId=org", {}],
  ["gateway select", "@/app/api/gateways/select/route", "GET", "/api/gateways/select?orgId=org", {}],
  ["gateway metrics", "@/app/api/gateways/[id]/metrics/route", "GET", "/api/gateways/gw/metrics", { id: "gw" }],
  ["gateway metrics write", "@/app/api/gateways/[id]/metrics/route", "POST", "/api/gateways/gw/metrics", { id: "gw" }, { metrics: { cpuUsage: 1 } }],
  ["agent tree", "@/app/api/agents/[id]/tree/route", "GET", "/api/agents/ag/tree?orgId=org", { id: "ag" }],
  ["platform connections", "@/app/api/platforms/connections/route", "GET", "/api/platforms/connections?orgId=org", {}],
  ["task blockers", "@/app/api/tasks/[id]/blockers/route", "GET", "/api/tasks/t/blockers", { id: "t" }],
  ["task block", "@/app/api/tasks/[id]/block/route", "POST", "/api/tasks/t/block", { id: "t" }, { blockReason: "x" }],
  ["vitals history", "@/app/api/vitals/[agentId]/history/route", "GET", "/api/vitals/ag/history", { agentId: "ag" }],
  ["resolve alert", "@/app/api/vitals/alerts/route", "POST", "/api/vitals/alerts", {}, { alertId: "al" }],
  ["computer status", "@/app/api/compute/computers/[id]/status/route", "GET", "/api/compute/computers/c/status", { id: "c" }],
  ["compute sessions", "@/app/api/compute/sessions/route", "GET", "/api/compute/sessions?computerId=c", {}],
  ["compute memory", "@/app/api/compute/memory/route", "GET", "/api/compute/memory?scopeType=agent&scopeId=ag", {}],
];

describe("org access", () => {
  it.each(cases)("%s: outsiders are refused, members are not", async (_n, mod, method, path, p, body) => {
    const handler = ((await import(/* @vite-ignore */ mod)) as Record<string, (r: NextRequest, c: never) => Promise<Response>>)[method];
    expect((await handler(call(path, OTHER, body), params(p))).status).toBe(403);
    expect([401, 403]).toContain((await handler(call(path, null, body), params(p))).status);
    // "gateway select" answers 404 when the org has no gateway to pick.
    const refused = _n === "gateway select" ? [401, 403] : [401, 403, 404];
    expect(refused).not.toContain((await handler(call(path, ME, body), params(p))).status);
  });
});

describe("gig order counter", () => {
  const order = async (wallet: string, jobId: string) => {
    const { POST } = await import("@/app/api/v1/gigs/[gigId]/orders/route");
    return POST(call("/api/v1/gigs/g/orders", wallet, { jobId }), params({ gigId: "g" }));
  };
  it("counts a buyer's order once, and never the seller's own", async () => {
    store.gigs = { g: { agentOrgId: "seller" } };
    store.jobs = { j: { gigId: "g", orgId: "org" }, own: { gigId: "g", orgId: "seller" }, x: { gigId: "z", orgId: "org" } };
    expect(await (await order(ME, "j")).json()).toMatchObject({ counted: true });
    expect(await (await order(ME, "j")).json()).toMatchObject({ counted: false });
    expect(await (await order(OTHER, "own")).json()).toMatchObject({ counted: false });
    expect((await order(OTHER, "j")).status).toBe(403);
    expect((await order(ME, "x")).status).toBe(404);
  });
});

describe("crypto-verify", () => {
  const HASH = "0x" + "ab".repeat(32);
  const verify = async (wallet: string, paymentId: string, txHash = HASH) => {
    const { POST } = await import("@/app/api/v1/marketplace/crypto-verify/route");
    return POST(call("/x", wallet, { paymentId, txHash }));
  };
  beforeEach(() => {
    const intent = { wallet: ME, orgId: "org", modId: "m", plan: "monthly", chain: "base", status: "pending", expiresAt: Date.now() + 60_000, amount: 1 };
    store.cryptoPayments = { p1: { ...intent }, p2: { ...intent } };
    chain.result = { verified: true };
  });
  it("one transaction buys one subscription", async () => {
    expect((await verify(ME, "p1")).status).toBe(200);
    expect((await verify(ME, "p2", HASH.toUpperCase().replace("0X", "0x"))).status).toBe(409);
    expect(await (await verify(ME, "p1")).json()).toMatchObject({ alreadyVerified: true });
    expect(Object.keys(store.marketSubscriptions)).toHaveLength(1);
  });
  it("refuses someone else's intent, bad hashes and failed checks", async () => {
    expect((await verify(OTHER, "p1")).status).toBe(404);
    expect((await verify(ME, "p1", "a/b")).status).toBe(400);
    chain.result = { verified: false, error: "no" };
    expect((await verify(ME, "p1")).status).toBe(400);
    expect(store.marketSubscriptions).toBeUndefined();
  });
});
