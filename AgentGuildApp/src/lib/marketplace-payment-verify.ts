/**
 * On-chain checks for marketplace subscriptions paid in crypto.
 *
 * A transaction pays for an intent only if it moved the full amount from the
 * buyer's own wallet to the treasury after the intent was created. The caller
 * then claims the hash (claimPaymentTx) so it can never pay twice.
 */
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { CHAIN_CONFIGS, USDC_DECIMALS } from "@/lib/chains";

export interface ExpectedPayment {
    chain: string;
    /** Canonical wallet address the money must come from. */
    payer: string;
    recipient: string;
    amount: number;
    /** Set when paying in USDC. */
    usdcContract?: string | null;
    notBeforeMs: number;
}

export type PaymentCheck = { verified: true } | { verified: false; error: string };

const ERC20_TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const LAMPORTS_PER_SOL = 1_000_000_000;
/** Block clocks drift a little from ours. */
const CLOCK_SKEW_MS = 60_000;

const fail = (error: string): PaymentCheck => ({ verified: false, error });

/** The one form a transaction hash is stored under, or null if it isn't one. */
export function normalizeTxHash(chain: string, txHash: unknown): string | null {
    if (typeof txHash !== "string") return null;
    const hash = txHash.trim();
    if (chain === "solana") return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(hash) ? hash : null;
    return /^0x[0-9a-fA-F]{64}$/.test(hash) ? hash.toLowerCase() : null;
}

export async function verifyPaymentTx(txHash: string, expected: ExpectedPayment): Promise<PaymentCheck> {
    try {
        return expected.chain === "solana"
            ? await verifySolana(txHash, expected)
            : await verifyEvm(txHash, expected);
    } catch (err) {
        return fail(err instanceof Error ? err.message : "Verification failed");
    }
}

async function verifySolana(txHash: string, p: ExpectedPayment): Promise<PaymentCheck> {
    const res = await fetch(CHAIN_CONFIGS.solana.rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getTransaction",
            params: [txHash, { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 }],
        }),
    });
    const tx = (await res.json()).result;
    if (!tx) return fail("Transaction not found or not finalized yet — try again in a few seconds");
    if (tx.meta?.err) return fail("Transaction failed on-chain");
    if (!tx.blockTime || tx.blockTime * 1000 < p.notBeforeMs - CLOCK_SKEW_MS) {
        return fail("Transaction is older than this payment request");
    }

    const keys: { pubkey: string; signer?: boolean }[] = tx.transaction?.message?.accountKeys ?? [];
    const delta = (i: number) => (tx.meta.postBalances[i] ?? 0) - (tx.meta.preBalances[i] ?? 0);
    const to = keys.findIndex((k) => k.pubkey === p.recipient);
    const from = keys.findIndex((k) => k.pubkey === p.payer && k.signer);
    if (to === -1) return fail("Recipient not found in transaction");
    if (from === -1) return fail("Payment must come from the wallet you are signed in with");

    const lamports = Math.round(p.amount * LAMPORTS_PER_SOL);
    if (delta(to) < lamports || -delta(from) < lamports) {
        return fail(`Insufficient amount: expected ${p.amount} SOL`);
    }
    return { verified: true };
}

async function verifyEvm(txHash: string, p: ExpectedPayment): Promise<PaymentCheck> {
    const chain = CHAIN_CONFIGS[p.chain];
    if (!chain) return fail(`Unknown chain: ${p.chain}`);

    const { JsonRpcProvider, parseUnits } = await import("ethers");
    const provider = new JsonRpcProvider(chain.rpc);
    try {
        const receipt = await provider.getTransactionReceipt(txHash);
        if (!receipt) return fail("Transaction not found or not yet confirmed");
        if (receipt.status !== 1) return fail("Transaction reverted on-chain");

        const block = await provider.getBlock(receipt.blockNumber);
        if (!block || block.timestamp * 1000 < p.notBeforeMs - CLOCK_SKEW_MS) {
            return fail("Transaction is older than this payment request");
        }

        if (p.usdcContract) {
            const topic = (address: string) => "0x" + address.toLowerCase().slice(2).padStart(64, "0");
            const token = p.usdcContract.toLowerCase();
            const paid = receipt.logs
                .filter((log) =>
                    log.address.toLowerCase() === token &&
                    log.topics[0] === ERC20_TRANSFER_TOPIC &&
                    log.topics[1]?.toLowerCase() === topic(p.payer) &&
                    log.topics[2]?.toLowerCase() === topic(p.recipient))
                .reduce((sum, log) => sum + BigInt(log.data), 0n);
            if (paid === 0n) return fail("No USDC transfer from your wallet to the recipient in this transaction");
            return paid >= parseUnits(String(p.amount), USDC_DECIMALS)
                ? { verified: true }
                : fail(`Insufficient USDC: expected ${p.amount}`);
        }

        const tx = await provider.getTransaction(txHash);
        if (!tx) return fail("Transaction data not found");
        if (tx.to?.toLowerCase() !== p.recipient.toLowerCase()) return fail("Transaction recipient does not match treasury");
        if (tx.from.toLowerCase() !== p.payer.toLowerCase()) return fail("Payment must come from the wallet you are signed in with");
        return tx.value >= parseUnits(String(p.amount), chain.nativeCurrency.decimals)
            ? { verified: true }
            : fail(`Insufficient amount: expected ${p.amount} ${chain.nativeCurrency.symbol}`);
    } finally {
        provider.destroy();
    }
}

/**
 * Give a verified transaction to one payment intent and activate its
 * subscription, all in one Firestore transaction. "tx-used" means another
 * intent already has the hash; "already-verified" means this intent was
 * settled by an earlier or concurrent request.
 */
export async function settlePayment(
    paymentRef: DocumentReference,
    txHash: string,
    subscription: Record<string, unknown>,
): Promise<"settled" | "already-verified" | "tx-used"> {
    const db = adminDb();
    return db.runTransaction(async (txn) => {
        const payment = (await txn.get(paymentRef)).data();
        if (payment?.status !== "pending") return "already-verified";
        const claimRef = db.collection("cryptoPaymentTxs").doc(`${payment.chain}_${txHash}`);
        if ((await txn.get(claimRef)).exists) return "tx-used";

        txn.create(claimRef, { paymentId: paymentRef.id, orgId: payment.orgId, claimedAt: FieldValue.serverTimestamp() });
        txn.update(paymentRef, { status: "verified", txHash, verifiedAt: FieldValue.serverTimestamp() });
        txn.create(db.collection("marketSubscriptions").doc(), subscription);
        return "settled";
    });
}
