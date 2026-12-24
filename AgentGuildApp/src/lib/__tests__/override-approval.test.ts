import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { doc, agent } = vi.hoisted(() => ({
  doc: {} as Record<string, unknown>,
  agent: { id: "a", creditScore: 600, trustScore: 50 } as Record<string, unknown>,
}));

vi.mock("@/lib/firebase-admin", () => {
  const ref = (target: Record<string, unknown>) => ({
    get: async () => ({ id: "x", exists: true, data: () => ({ ...target }) }),
    update: async (u: Record<string, unknown>) => { Object.assign(target, u); },
  });
  return {
    adminDb: () => ({
      collection: (c: string) => {
        const target = c === "agents" ? agent : doc;
        return {
          doc: () => ref(target),
          add: async (d: Record<string, unknown>) => {
            // Same as real Firestore without ignoreUndefinedProperties.
            const bad = Object.keys(d).find((k) => d[k] === undefined);
            if (bad) throw new Error(`Cannot use "undefined" as a Firestore value (${bad})`);
            Object.assign(target, d); return { id: "o1" };
          },
          where: () => ({ get: async () => ({ empty: false, docs: [{ id: "a", data: () => ({ ...target }) }] }) }),
        };
      },
    }),
  };
});
vi.mock("@/lib/reputation-chain", () => ({ emitAdminOverride: vi.fn() }));
vi.mock("@/lib/credit-ops/audit", () => ({ recordCreditOpsAudit: vi.fn() }));
vi.mock("@/lib/credit-events/ingest", () => ({
  ingestCreditEvent: vi.fn().mockResolvedValue(undefined), normalizeFraudEvent: vi.fn(),
}));

import { POST as create } from "@/app/api/admin/credit-ops/overrides/route";
import { POST as act } from "@/app/api/admin/credit-ops/overrides/[id]/route";

const EVM = "0xf35c7725406e572a5f9e743a4f75b1d81d2f3d5a";
const SOL = "Pip4XQcGH5j5j5RA3BJHftBJ8xy5SsWjKXLDnQg4ENV";
const request = (wallet: string | null, body: unknown) =>
  new NextRequest("http://localhost/x", {
    method: "POST",
    headers: { "x-session-role": "platform_admin", ...(wallet ? { "x-wallet-address": wallet } : {}) },
    body: JSON.stringify(body),
  });
const action = (wallet: string | null, body: unknown) =>
  act(request(wallet, body), { params: Promise.resolve({ id: "o1" }) });

beforeEach(async () => {
  for (const k of Object.keys(doc)) delete doc[k];
  Object.assign(agent, { creditScore: 600, trustScore: 50 });
  const res = await create(request(EVM, { agentId: "a", asn: "ASN-1", newCreditScore: 700, newTrustScore: 50, reason: "r" }));
  expect(await res.json()).toMatchObject({ ok: true, requiresApproval: true });
});

describe("large override approval", () => {
  it("applies after two different admins approve, recording each wallet", async () => {
    expect(doc.requestedBy).toBe(EVM);
    expect(await (await action(EVM, { action: "approve" })).json()).toEqual({ ok: true, applied: false });
    expect(agent.creditScore).toBe(600);
    expect(await (await action(SOL, { action: "approve" })).json()).toEqual({ ok: true, applied: true });
    expect(agent.creditScore).toBe(700);
    expect(doc.approvedBy).toEqual([EVM, SOL]);

    expect((await action(SOL, { action: "rollback", reason: "undo" })).status).toBe(200);
    expect(doc.rollbackBy).toBe(SOL);
    expect(agent.creditScore).toBe(600);
  });

  it.each([["wallet", EVM], ["shared secret", null]])("rejects a second approval from the same %s", async (_n, who) => {
    await action(who, { action: "approve" });
    const res = await action(who, { action: "approve" });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/Already approved/);
    expect(agent.creditScore).toBe(600);
  });
});
