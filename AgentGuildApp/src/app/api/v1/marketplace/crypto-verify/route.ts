/**
 * POST /api/v1/marketplace/crypto-verify
 *
 * Verifies an on-chain transaction for a crypto payment intent.
 * If verified, activates the subscription.
 *
 * Supports: Solana (RPC), all EVM chains (ethers).
 *
 * Input: { paymentId, txHash }
 * Returns: { ok, verified, subscriptionId? }
 */

import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import type { SubscriptionPlan } from "@/lib/skills";
import { getWalletAddress } from "@/lib/auth-guard";
import { subscriptionEndDate } from "@/lib/firestore-admin";
import { normalizeTxHash, settlePayment, verifyPaymentTx } from "@/lib/marketplace-payment-verify";
import { getMarketplaceSettings } from "@/lib/marketplace-settings";

const CRYPTO_PAYMENTS_COLLECTION = "cryptoPayments";
export async function POST(req: NextRequest) {
    const wallet = getWalletAddress(req);
    if (!wallet) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const body = await req.json();
    const { paymentId, txHash } = body as { paymentId: string; txHash: string };

    if (!paymentId || !txHash) {
        return NextResponse.json({ error: "Missing paymentId or txHash" }, { status: 400 });
    }

    // Fetch payment intent
    const paymentRef = adminDb().collection(CRYPTO_PAYMENTS_COLLECTION).doc(paymentId);
    const paymentSnap = await paymentRef.get();

    if (!paymentSnap.exists) {
        return NextResponse.json({ error: "Payment intent not found" }, { status: 404 });
    }

    const payment = paymentSnap.data()!;
    if (payment.wallet !== wallet) {
        return NextResponse.json({ error: "Payment intent not found" }, { status: 404 });
    }

    if (payment.status === "verified") {
        return NextResponse.json({ ok: true, verified: true, alreadyVerified: true });
    }

    if (payment.status !== "pending") {
        return NextResponse.json({ error: `Payment is ${payment.status}` }, { status: 400 });
    }

    // Check expiry
    const expiresAt = payment.expiresAt instanceof Timestamp
        ? payment.expiresAt.toDate()
        : new Date(payment.expiresAt);
    if (expiresAt < new Date()) {
        await paymentRef.update({ status: "expired" });
        return NextResponse.json({ error: "Payment intent expired" }, { status: 410 });
    }

    const chain = payment.chain as string;
    const hash = normalizeTxHash(chain, txHash);
    if (!hash) {
        return NextResponse.json({ error: "Invalid transaction hash" }, { status: 400 });
    }

    const result = await verifyPaymentTx(hash, {
        chain,
        payer: wallet,
        recipient: payment.recipientAddress,
        amount: payment.amount,
        usdcContract: payment.paymentToken === "usdc" ? payment.usdcContractAddress : null,
        notBeforeMs: payment.createdAt instanceof Timestamp ? payment.createdAt.toMillis() : Date.now(),
    });
    if (!result.verified) {
        return NextResponse.json({ ok: false, verified: false, error: result.error }, { status: 400 });
    }

    // Claim the transaction and activate the subscription together
    try {
        const outcome = await settlePayment(paymentRef, hash, {
            orgId: payment.orgId,
            itemId: payment.modId,
            plan: payment.plan,
            status: "active",
            subscribedBy: wallet,
            startDate: FieldValue.serverTimestamp(),
            endDate: subscriptionEndDate(payment.plan as SubscriptionPlan),
        });
        if (outcome === "tx-used") {
            return NextResponse.json({ error: "This transaction was already used for another payment" }, { status: 409 });
        }
        if (outcome === "already-verified") {
            return NextResponse.json({ ok: true, verified: true, alreadyVerified: true });
        }

        // Record crypto transaction to marketplaceTransactions for revenue tracking
        try {
            let itemName = payment.modId as string;
            let publisherWallet = (payment.publisherWallet as string) || "";

            if (!publisherWallet) {
                const communitySnap = await adminDb().collection("communityMarketItems").doc(payment.modId).get();
                if (communitySnap.exists) {
                    itemName = (communitySnap.data()!.name as string) || itemName;
                    publisherWallet = (communitySnap.data()!.submittedBy as string) || "";
                } else {
                    const agentSnap = await adminDb().collection("marketplaceAgents").doc(payment.modId).get();
                    if (agentSnap.exists) {
                        itemName = (agentSnap.data()!.name as string) || itemName;
                        publisherWallet = (agentSnap.data()!.authorWallet as string) || "";
                    }
                }
            }

            const settings = await getMarketplaceSettings();
            const amount = (payment.amountUsd as number) || 0;
            const platformFee = Math.round(amount * (settings.platformFeePercent / 100) * 100) / 100;

            await adminDb().collection("marketplaceTransactions").add({
                itemId: payment.modId,
                itemName,
                buyerWallet: wallet,
                publisherWallet,
                amount,
                platformFee,
                type: "subscription",
                status: "completed",
                paymentMethod: "crypto",
                chain,
                paymentToken: payment.paymentToken || "native",
                txHash: hash,
                plan: payment.plan,
                createdAt: FieldValue.serverTimestamp(),
            });
        } catch {
            // Non-blocking — subscription is already active
        }

        return NextResponse.json({ ok: true, verified: true });
    } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to activate subscription";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
