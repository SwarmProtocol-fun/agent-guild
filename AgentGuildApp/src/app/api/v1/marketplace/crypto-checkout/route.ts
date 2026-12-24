/**
 * POST /api/v1/marketplace/crypto-checkout
 *
 * Creates a crypto payment intent for mod subscriptions.
 * Returns a payment ID, recipient address, and amount for the user to pay on-chain.
 *
 * Supports the chains in CHECKOUT_CHAINS. Prices are in USD: USDC is charged 1:1,
 * native currency at the live rate. The payment must come from the signed-in wallet.
 * Testnet chains are refused in production unless ALLOW_TESTNET_PAYMENTS=1.
 *
 * Input: { modId, plan, orgId, chain, paymentToken?: "native" | "usdc" }
 * Returns: { ok, paymentId, recipientAddress, amount, currency, expiresAt, paymentToken, usdcContractAddress? }
 */

import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import { SKILL_REGISTRY, type MarketPricing, type SubscriptionPlan } from "@/lib/skills";
// [agent-guild-core] mod-gateway extracted — remote mod lookup disabled
const getModService = async (_id: string): Promise<{ name?: string; pricing?: MarketPricing } | null> => null;
import { CHAIN_CONFIGS, CHECKOUT_CHAINS, NATIVE_PRICE_ASSET, USDC_CONTRACTS } from "@/lib/chains";
import { getWalletAddress, requireOrgMember } from "@/lib/auth-guard";
import { getUsdPrice } from "@/lib/lending/prices";
import { isAddress } from "viem";

const CRYPTO_PAYMENTS_COLLECTION = "cryptoPayments";

/** Valid chain keys that accept payments */
const VALID_PAYMENT_CHAINS = new Set<string>(CHECKOUT_CHAINS.map((c) => c.key));

/** Paying with worthless testnet coins must not buy a real subscription. */
function isTestnet(chain: string): boolean {
    return chain === "sepolia" || (chain === "solana" && process.env.SOLANA_CLUSTER !== "mainnet-beta");
}

/** Sentinel addresses that indicate "not configured" */
const UNCONFIGURED_ADDRESSES = new Set([
    "0.0.0000000",
    "11111111111111111111111111111111",
    "",
    undefined,
]);

/** Get recipient (treasury) address for a chain */
function getRecipientAddress(chain: string): string | undefined {
    return CHAIN_CONFIGS[chain]?.contracts.treasury;
}

export async function POST(req: NextRequest) {
    const wallet = getWalletAddress(req);
    if (!wallet) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const body = await req.json();
    const { modId, plan, orgId, chain, paymentToken = "native" } = body as {
        modId: string;
        plan: SubscriptionPlan;
        orgId: string;
        chain: string;
        paymentToken?: "native" | "usdc";
    };

    if (!modId || !plan || !orgId || !chain) {
        return NextResponse.json({ error: "Missing modId, plan, orgId, or chain" }, { status: 400 });
    }

    if (!VALID_PAYMENT_CHAINS.has(chain)) {
        return NextResponse.json({
            error: `Invalid chain "${chain}". Supported: ${[...VALID_PAYMENT_CHAINS].join(", ")}`,
        }, { status: 400 });
    }

    const auth = await requireOrgMember(req, orgId);
    if (!auth.ok) {
        return NextResponse.json({ error: auth.error }, { status: auth.status || 403 });
    }

    if (isTestnet(chain) && process.env.NODE_ENV === "production" && process.env.ALLOW_TESTNET_PAYMENTS !== "1") {
        return NextResponse.json({ error: `${CHAIN_CONFIGS[chain].name} payments are not accepted here` }, { status: 400 });
    }

    if (isAddress(wallet) === (chain === "solana")) {
        return NextResponse.json({
            error: `Sign in with the ${chain === "solana" ? "Solana" : "Ethereum"} wallet you want to pay from`,
        }, { status: 400 });
    }

    if (paymentToken !== "native" && paymentToken !== "usdc") {
        return NextResponse.json({ error: "paymentToken must be 'native' or 'usdc'" }, { status: 400 });
    }

    // USDC not available on all chains
    if (paymentToken === "usdc" && !USDC_CONTRACTS[chain]) {
        return NextResponse.json({
            error: `USDC not available on ${chain}. Use native currency instead.`,
        }, { status: 400 });
    }

    const priceAsset = NATIVE_PRICE_ASSET[chain];
    if (paymentToken === "native" && !priceAsset) {
        return NextResponse.json({
            error: `${CHAIN_CONFIGS[chain].nativeCurrency.symbol} payments are not supported. Pay with USDC instead.`,
        }, { status: 400 });
    }

    // Look up pricing
    const staticMod = SKILL_REGISTRY.find((s) => s.id === modId);
    const remoteMod = !staticMod ? await getModService(modId) : null;
    const pricing = staticMod?.pricing || remoteMod?.pricing;

    if (!pricing || pricing.model === "free") {
        return NextResponse.json({ error: "This mod is free" }, { status: 400 });
    }

    const tier = pricing.tiers?.find((t) => t.plan === plan);
    if (!tier) {
        return NextResponse.json({ error: `Plan "${plan}" not available` }, { status: 400 });
    }

    const recipientAddress = getRecipientAddress(chain);
    if (!recipientAddress || UNCONFIGURED_ADDRESSES.has(recipientAddress)) {
        return NextResponse.json({ error: `${chain} treasury address not configured` }, { status: 503 });
    }

    const chainConfig = CHAIN_CONFIGS[chain];
    const currency = paymentToken === "usdc" ? "USDC" : chainConfig.nativeCurrency.symbol;
    let amount: number;
    let amountUsd: number;
    try {
        // Tiers are priced in USD, or in SOL.
        const inSol = tier.currency?.toUpperCase() === "SOL";
        amountUsd = inSol ? tier.price * (await getUsdPrice("sol")) : tier.price;
        amount =
            paymentToken === "usdc" ? amountUsd
            : inSol && chain === "solana" ? tier.price
            : amountUsd / (await getUsdPrice(priceAsset!));
        // Rounded up to 6 decimals, which USDC and every supported coin can represent.
        amount = Math.ceil(Number((amount * 1e6).toFixed(3))) / 1e6;
    } catch (err) {
        return NextResponse.json({ error: err instanceof Error ? err.message : "Price unavailable" }, { status: 503 });
    }

    // Resolve publisherWallet for revenue attribution
    let publisherWallet = "";
    const communitySnap = await adminDb().collection("communityMarketItems").doc(modId).get();
    if (communitySnap.exists) {
        publisherWallet = (communitySnap.data()!.submittedBy as string) || "";
    } else {
        const agentSnap = await adminDb().collection("marketplaceAgents").doc(modId).get();
        if (agentSnap.exists) {
            publisherWallet = (agentSnap.data()!.authorWallet as string) || "";
        }
    }

    // Create payment intent in Firestore
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 min expiry

    const usdcContractAddress = paymentToken === "usdc" ? USDC_CONTRACTS[chain] : undefined;

    try {
        const ref = await adminDb().collection(CRYPTO_PAYMENTS_COLLECTION).add({
            modId,
            plan,
            orgId,
            chain,
            wallet,
            recipientAddress,
            amount,
            amountUsd: Math.round(amountUsd * 100) / 100,
            currency,
            paymentToken,
            usdcContractAddress: usdcContractAddress || null,
            publisherWallet,
            status: "pending",
            expiresAt,
            createdAt: FieldValue.serverTimestamp(),
        });

        return NextResponse.json({
            ok: true,
            paymentId: ref.id,
            recipientAddress,
            amount,
            currency,
            paymentToken,
            usdcContractAddress,
            chainName: chainConfig.name,
            explorerTxUrl: chainConfig.explorer.txUrl("TX_HASH_PLACEHOLDER").replace("TX_HASH_PLACEHOLDER", ""),
            expiresAt: expiresAt.toISOString(),
        });
    } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to create payment intent";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
