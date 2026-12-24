// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/firebase-admin", () => ({ adminDb: vi.fn() }));
import { verifyPaymentTx } from "@/lib/marketplace-payment-verify";

const NOW = 1_800_000_000_000;
const expected = { chain: "solana", payer: "PAYER", recipient: "TREASURY", amount: 0.5, notBeforeMs: NOW };
const tx = (over: Record<string, unknown> = {}, payer = "PAYER", signer = true, paid = 500_000_000) => ({
  blockTime: NOW / 1000 + 5,
  meta: { err: null, preBalances: [1e9, 0], postBalances: [1e9 - paid - 5000, paid] },
  transaction: { message: { accountKeys: [{ pubkey: payer, signer }, { pubkey: "TREASURY", signer: false }] } },
  ...over,
});
const check = (result: unknown) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result })));
  return verifyPaymentTx("sig", expected);
};
afterEach(() => vi.unstubAllGlobals());

describe("verifyPaymentTx (Solana)", () => {
  it("accepts the full amount from the buyer's own wallet", async () => expect(await check(tx())).toEqual({ verified: true }));
  it.each<[string, unknown]>([
    ["someone else's payment", tx({}, "STRANGER")],
    ["a payer who didn't sign", tx({}, "PAYER", false)],
    ["a short payment", tx({}, "PAYER", true, 480_000_000)],
    ["an old transaction", tx({ blockTime: NOW / 1000 - 3600 })],
    ["a failed transaction", tx({ meta: { err: {}, preBalances: [], postBalances: [] } })],
    ["an unknown transaction", null],
  ])("rejects %s", async (_n, t) => expect((await check(t)).verified).toBe(false));
});
