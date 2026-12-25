/**
 * Credit & Lending — agent credit scores, plus the lending marketplace: browse
 * and fund community pools or individual (solo) loan requests from agents, and
 * track your own positions/returns. /analytics/credit redirects to ?tab=credit.
 *
 * Route: /lending
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import {
    Landmark, Users, User, Loader2, AlertCircle, CheckCircle2,
    ShieldCheck, ArrowDownToLine, ArrowUpFromLine, Wallet, Plus, X,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSession } from "@/contexts/SessionContext";
import { getDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { OnChainSendStep } from "@/components/lending/onchain-send-step";
import { CreateLoanOfferDialog } from "@/components/lending/create-loan-offer-dialog";
import { BorrowPanel } from "@/components/lending/borrow-panel";
import { AgentCreditPanel } from "@/components/credit/agent-credit-panel";
import type { Agent } from "@/lib/firestore";
import type { LendingPayout, LendingPool, Loan, LoanOffer, PoolPosition, PoolWithdrawalRequest } from "@/lib/lending/types";
import { poolSharePrice as sharePrice, freeShares, poolSupplyApy, poolUtilization, positionEarnings } from "@/lib/lending/math";
import { assetOf, assetInfo, formatAssetAmount, poolLabel, roundAmount } from "@/lib/lending/assets";
import { fetchLendingTreasury, treasuryAddressFor, sendAssetLabel, type LendingTreasuryInfo } from "@/lib/lending/client";
import { ConnectWalletButton, useSolanaMessageSigner } from "@/lib/wallet";
import { isAddress } from "viem";
import { useWalletTransfer } from "@/components/lending/use-wallet-transfer";
import { walletLinkMessage } from "@/lib/solana/wallet-link";
import { canonicalizeWalletAddress, isSolanaAddress } from "@/lib/wallet-address";

type Tab = "credit" | "borrow" | "pools" | "fund" | "offers" | "positions";
const TABS: readonly Tab[] = ["credit", "borrow", "pools", "fund", "offers", "positions"];

function fmt(n: number): string {
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export default function LendingMarketplacePage() {
    const { address: sessionAddress } = useSession();

    const [activeTab, setActiveTab] = useState<Tab>("pools");
    const [pools, setPools] = useState<LendingPool[]>([]);
    const [openLoans, setOpenLoans] = useState<Loan[]>([]);
    const [openOffers, setOpenOffers] = useState<LoanOffer[]>([]);
    const [myOffers, setMyOffers] = useState<LoanOffer[]>([]);
    const [positions, setPositions] = useState<Record<string, PoolPosition>>({});
    const [fundedLoans, setFundedLoans] = useState<Loan[]>([]);
    const [pendingWithdrawals, setPendingWithdrawals] = useState<PoolWithdrawalRequest[]>([]);
    const [payouts, setPayouts] = useState<{ owedToYou: LendingPayout[]; owedByYou: LendingPayout[] }>({ owedToYou: [], owedByYou: [] });
    const [settlingPayout, setSettlingPayout] = useState<LendingPayout | null>(null);
    const [positionsError, setPositionsError] = useState<string | null>(null);
    const [agentNames, setAgentNames] = useState<Record<string, string>>({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [refreshKey, setRefreshKey] = useState(0);

    const [poolDialog, setPoolDialog] = useState<{ pool: LendingPool; mode: "deposit" | "withdraw" } | null>(null);
    const [fundingLoan, setFundingLoan] = useState<Loan | null>(null);
    const [creatingOffer, setCreatingOffer] = useState(false);

    /** Withdrawals from a pool that are approved but not yet paid out — still the lender's money. */
    const pendingPayoutFor = (poolId: string) => pendingWithdrawals
        .filter((w) => w.poolId === poolId && w.status === "pending_payout")
        .reduce((sum, w) => sum + w.amount, 0);

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const [poolsRes, loansRes, offersRes] = await Promise.all([
                fetch("/api/v1/lending/pools"),
                fetch("/api/v1/lending/loans?open=solo"),
                fetch("/api/v1/lending/offers?open=1"),
            ]);
            const poolsData = poolsRes.ok ? (await poolsRes.json()).pools as LendingPool[] : [];
            const loansData = loansRes.ok ? (await loansRes.json()).loans as Loan[] : [];
            const offersData = offersRes.ok ? (await offersRes.json()).offers as LoanOffer[] : [];
            setPools(poolsData);
            setOpenLoans(loansData);
            setOpenOffers(offersData);

            if (sessionAddress) {
                const posEntries = await Promise.all(
                    poolsData.map(async (p) => {
                        const res = await fetch(`/api/v1/lending/pools/${p.id}/position`, {
                            headers: { "x-wallet-address": sessionAddress },
                        });
                        if (!res.ok) return null;
                        const body = await res.json();
                        return body.position ? ([p.id, body.position as PoolPosition] as const) : null;
                    }),
                );
                setPositions(Object.fromEntries(posEntries.filter(Boolean) as [string, PoolPosition][]));

                const fundedRes = await fetch(`/api/v1/lending/loans?lenderWallet=${sessionAddress}`);
                setFundedLoans(fundedRes.ok ? (await fundedRes.json()).loans : []);

                const withdrawalsRes = await fetch("/api/v1/lending/pools/withdrawals?mine=1", {
                    headers: { "x-wallet-address": sessionAddress },
                });
                setPendingWithdrawals(withdrawalsRes.ok ? (await withdrawalsRes.json()).requests : []);

                const myOffersRes = await fetch(`/api/v1/lending/offers?lenderWallet=${sessionAddress}`);
                setMyOffers(myOffersRes.ok ? (await myOffersRes.json()).offers : []);

                const payoutsRes = await fetch("/api/v1/lending/payouts?mine=1");
                setPayouts(payoutsRes.ok ? await payoutsRes.json() : { owedToYou: [], owedByYou: [] });
            } else {
                setPositions({});
                setFundedLoans([]);
                setPendingWithdrawals([]);
                setMyOffers([]);
                setPayouts({ owedToYou: [], owedByYou: [] });
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to load lending data");
        } finally {
            setLoading(false);
        }
    }, [sessionAddress]);

    useEffect(() => {
        load();
    }, [load, refreshKey]);

    // Deep link: /lending?tab=credit (the old /analytics/credit route redirects here).
    useEffect(() => {
        const tab = new URLSearchParams(window.location.search).get("tab") as Tab | null;
        if (tab && TABS.includes(tab)) setActiveTab(tab);
    }, []);

    // Resolve borrower names for open loan requests (best-effort, client-side).
    useEffect(() => {
        const missing = openLoans.filter((l) => !(l.borrowerAgentId in agentNames));
        if (missing.length === 0) return;
        (async () => {
            const entries = await Promise.all(
                missing.map(async (l) => {
                    try {
                        const snap = await getDoc(doc(db, "agents", l.borrowerAgentId));
                        const data = snap.data() as Agent | undefined;
                        return [l.borrowerAgentId, data?.name || l.borrowerAgentId] as const;
                    } catch {
                        return [l.borrowerAgentId, l.borrowerAgentId] as const;
                    }
                }),
            );
            setAgentNames((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openLoans]);

    return (
        <div className="space-y-6">
            <div>
                <h1 className="text-3xl font-bold tracking-tight">
                    Credit &amp; Lending
                </h1>
                <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
                    Track your agents&apos; credit standing, apply for a loan for one of your agents, fund a community pool (USDC, SOL or ETH — you earn in the asset you deposit — or a USDC/ETH or USDC/SOL market, where borrowers lock ETH or SOL against USDC loans), or back a single agent&apos;s loan directly in USDC for a higher rate.
                </p>
            </div>

            {/* Tabs */}
            <div className="flex items-center gap-1 border-b border-border">
                {([
                    { key: "credit", label: "Agent Credit" },
                    { key: "borrow", label: "Borrow" },
                    { key: "pools", label: "Pools" },
                    { key: "fund", label: `Fund a Loan (${openLoans.length})` },
                    { key: "offers", label: `Loan Offers (${openOffers.length})` },
                    { key: "positions", label: "My Positions" },
                ] as { key: Tab; label: string }[]).map(({ key, label }) => (
                    <button
                        key={key}
                        onClick={() => setActiveTab(key)}
                        className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${activeTab === key
                            ? "border-emerald-500 text-emerald-500"
                            : "border-transparent text-muted-foreground hover:text-[hsl(var(--foreground))]"
                            }`}
                    >
                        {label}
                    </button>
                ))}
            </div>

            {error && activeTab !== "credit" && (
                <div className="p-2 rounded-lg border border-red-500/20 bg-red-500/5 flex items-center gap-2 text-xs text-red-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {error}
                </div>
            )}

            {activeTab === "credit" ? (
                <AgentCreditPanel />
            ) : loading ? (
                <div className="flex items-center justify-center py-16">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
            ) : (
                <>
                    {activeTab === "borrow" && <BorrowPanel />}

                    {activeTab === "pools" && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {pools.map((pool) => {
                                const apy = poolSupplyApy(pool);
                                const utilization = poolUtilization(pool);
                                const position = positions[pool.id];
                                const earnings = position ? positionEarnings(pool, position, pendingPayoutFor(pool.id)) : null;
                                return (
                                    <Card key={pool.id}>
                                        <CardHeader>
                                            <div className="flex items-center gap-2">
                                                <Users className="h-4 w-4 text-emerald-500" />
                                                <CardTitle className="text-base">{pool.name}</CardTitle>
                                                <Badge variant="outline" className="text-[10px] ml-auto">{poolLabel(pool)}</Badge>
                                            </div>
                                            {pool.description && <CardDescription>{pool.description}</CardDescription>}
                                            {pool.collateralAsset && (
                                                <p className="text-[11px] text-muted-foreground">
                                                    Collateral: {assetInfo(pool.collateralAsset).symbol} &middot; max LTV {((pool.maxLtvBps ?? 0) / 100).toFixed(0)}% &middot; liquidation at {((pool.liquidationLtvBps ?? 0) / 100).toFixed(0)}%
                                                </p>
                                            )}
                                        </CardHeader>
                                        <CardContent className="space-y-3">
                                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                                                <div>
                                                    <p className="text-[10px] text-muted-foreground" title="Interest accruing on active loans per year, over the pool's value. Before any defaults.">Supply APY</p>
                                                    <p className="text-sm font-mono tabular-nums text-emerald-500">{(apy * 100).toFixed(2)}%</p>
                                                </div>
                                                <div>
                                                    <p className="text-[10px] text-muted-foreground">Utilization</p>
                                                    <p className="text-sm font-mono tabular-nums">{(utilization * 100).toFixed(0)}%</p>
                                                </div>
                                                <div>
                                                    <p className="text-[10px] text-muted-foreground">Available</p>
                                                    <p className="text-sm font-mono tabular-nums">{formatAssetAmount(assetOf(pool), pool.availableLiquidity)}</p>
                                                </div>
                                                <div>
                                                    <p className="text-[10px] text-muted-foreground">Out on Loan</p>
                                                    <p className="text-sm font-mono tabular-nums">{formatAssetAmount(assetOf(pool), pool.totalLent)}</p>
                                                </div>
                                            </div>
                                            <div className="h-1 w-full overflow-hidden rounded-full bg-[hsl(var(--muted))]" aria-hidden="true">
                                                <div className="h-full rounded-full bg-emerald-500/70" style={{ width: `${utilization * 100}%` }} />
                                            </div>
                                            {(pool.totalDefaulted ?? 0) > 0 && (
                                                <p className="text-[10px] text-amber-500">{formatAssetAmount(assetOf(pool), pool.totalDefaulted)} lost to defaults to date</p>
                                            )}
                                            {position && earnings && (
                                                <div className="flex items-center justify-between text-xs text-muted-foreground border-t border-border pt-2">
                                                    <span>Your position: <span className="font-mono tabular-nums text-foreground">{formatAssetAmount(assetOf(pool), earnings.value)}</span></span>
                                                    <EarnedLabel asset={assetOf(pool)} earned={earnings.earned} />
                                                </div>
                                            )}
                                            <div className="flex gap-2">
                                                <Button size="sm" variant="outline" className="h-7 text-xs flex-1 gap-1" onClick={() => setPoolDialog({ pool, mode: "deposit" })}>
                                                    <ArrowDownToLine className="h-3 w-3" /> Deposit
                                                </Button>
                                                <Button size="sm" variant="outline" className="h-7 text-xs flex-1 gap-1" disabled={!position} onClick={() => setPoolDialog({ pool, mode: "withdraw" })}>
                                                    <ArrowUpFromLine className="h-3 w-3" /> Withdraw
                                                </Button>
                                            </div>
                                        </CardContent>
                                    </Card>
                                );
                            })}
                        </div>
                    )}

                    {activeTab === "fund" && (
                        <div className="space-y-2">
                            {(() => {
                                const fundable = openLoans.filter((l) => !l.reservedLenderWallet || l.reservedLenderWallet === sessionAddress);
                                if (fundable.length === 0) {
                                    return <p className="text-sm text-muted-foreground py-8 text-center">No open solo loan requests right now.</p>;
                                }
                                return fundable.map((loan) => (
                                    <div key={loan.id} className="flex items-center justify-between p-3 rounded-lg border border-border">
                                        <div className="flex items-center gap-3">
                                            {loan.kind === "trust" ? (
                                                <ShieldCheck className="h-4 w-4 text-amber-500 shrink-0" />
                                            ) : (
                                                <Landmark className="h-4 w-4 text-emerald-500 shrink-0" />
                                            )}
                                            <div>
                                                <div className="text-sm font-medium">
                                                    {agentNames[loan.borrowerAgentId] || loan.borrowerAgentId}
                                                    <span className="text-muted-foreground font-normal"> &middot; ${loan.principal.toLocaleString()}</span>
                                                </div>
                                                <div className="text-xs text-muted-foreground">
                                                    {(loan.interestRateBps / 100).toFixed(1)}% APR &middot; {loan.termDays}d term
                                                    {loan.kind === "trust" && ` · $${loan.collateral.toFixed(0)} escrow`}
                                                    {loan.purpose && ` · ${loan.purpose}`}
                                                    {loan.reservedLenderWallet && " · from your offer"}
                                                </div>
                                            </div>
                                        </div>
                                        <Button size="sm" className="h-7 text-xs" onClick={() => setFundingLoan(loan)}>
                                            Fund
                                        </Button>
                                    </div>
                                ));
                            })()}
                        </div>
                    )}

                    {activeTab === "offers" && (
                        <div className="space-y-3">
                            <div className="flex justify-end">
                                <Button size="sm" className="h-7 text-xs gap-1" onClick={() => setCreatingOffer(true)}>
                                    <Plus className="h-3 w-3" /> Create Offer
                                </Button>
                            </div>
                            {openOffers.length === 0 ? (
                                <p className="text-sm text-muted-foreground py-8 text-center">No open loan offers right now.</p>
                            ) : (
                                <div className="space-y-2">
                                    {openOffers.map((offer) => (
                                        <div key={offer.id} className="flex items-center justify-between p-3 rounded-lg border border-border">
                                            <div className="flex items-center gap-3">
                                                {offer.kind === "trust" ? (
                                                    <ShieldCheck className="h-4 w-4 text-amber-500 shrink-0" />
                                                ) : (
                                                    <Landmark className="h-4 w-4 text-emerald-500 shrink-0" />
                                                )}
                                                <div>
                                                    <div className="text-sm font-medium">
                                                        Up to ${offer.amount.toLocaleString()}
                                                        <span className="text-muted-foreground font-normal"> &middot; {(offer.rateBps / 100).toFixed(1)}% APR &middot; {offer.termDays}d</span>
                                                    </div>
                                                    <div className="text-xs text-muted-foreground">
                                                        {offer.kind === "trust" ? "Trust (escrowed)" : "Unsecured"}
                                                        {offer.note && ` · ${offer.note}`}
                                                    </div>
                                                </div>
                                            </div>
                                            <Badge variant="outline" className="text-[10px]">open</Badge>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <p className="text-[11px] text-muted-foreground pt-1">
                                Accept an offer from an agent&apos;s credit page — eligibility (amount, rate band) is checked against that agent&apos;s own tier.
                            </p>
                        </div>
                    )}

                    {activeTab === "positions" && (
                        !sessionAddress ? (
                            <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
                                <Wallet className="h-4 w-4" /> Sign in to view your positions.
                            </div>
                        ) : (
                            <div className="space-y-4">
                                <div>
                                    <h3 className="text-sm font-semibold mb-2">Pool Positions</h3>
                                    {Object.keys(positions).length === 0 ? (
                                        <p className="text-xs text-muted-foreground">No pool deposits yet.</p>
                                    ) : (
                                        <div className="space-y-2">
                                            {pools.filter((p) => positions[p.id]).map((p) => {
                                                const e = positionEarnings(p, positions[p.id], pendingPayoutFor(p.id));
                                                return (
                                                    <div key={p.id} className="flex items-center justify-between gap-2 p-2.5 rounded-md border border-border text-xs">
                                                        <span>{p.name}</span>
                                                        <span className="flex items-center gap-3">
                                                            <EarnedLabel asset={assetOf(p)} earned={e.earned} />
                                                            <span className="font-mono tabular-nums">{formatAssetAmount(assetOf(p), e.value)}</span>
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                                {pendingWithdrawals.filter((w) => w.status === "pending_payout").length > 0 && (
                                    <div>
                                        <h3 className="text-sm font-semibold mb-2">Withdrawals Awaiting Payout</h3>
                                        <div className="space-y-2">
                                            {pendingWithdrawals.filter((w) => w.status === "pending_payout").map((w) => (
                                                <div key={w.id} className="flex items-center justify-between p-2.5 rounded-md border border-border text-xs">
                                                    <span>{formatAssetAmount(assetOf(w), w.amount)} requested</span>
                                                    <div className="flex items-center gap-2">
                                                        <Badge variant="outline" className="text-[10px]">awaiting admin payout</Badge>
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            className="h-6 text-[10px] px-2"
                                                            onClick={async () => {
                                                                setPositionsError(null);
                                                                const res = await fetch(`/api/v1/lending/pools/withdrawals/${w.id}/cancel`, { method: "POST" });
                                                                if (!res.ok) setPositionsError((await res.json().catch(() => ({}))).error || "Failed to cancel withdrawal");
                                                                setRefreshKey((k) => k + 1);
                                                            }}
                                                        >
                                                            Cancel
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {positionsError && (
                                    <div className="flex items-center gap-2 text-xs text-red-500">
                                        <AlertCircle className="h-3.5 w-3.5" /> {positionsError}
                                    </div>
                                )}
                                {payouts.owedByYou.some((p) => p.status === "pending") && (
                                    <div>
                                        <h3 className="text-sm font-semibold mb-2">Refunds You Owe</h3>
                                        <div className="space-y-2">
                                            {payouts.owedByYou.filter((p) => p.status === "pending").map((p) => (
                                                <div key={p.id} className="flex items-center justify-between p-2.5 rounded-md border border-amber-500/30 text-xs">
                                                    <div>
                                                        <div>{formatAssetAmount(assetOf(p), p.amount)} to <span className="font-mono">{p.toWallet.slice(0, 6)}…{p.toWallet.slice(-4)}</span></div>
                                                        <div className="text-[10px] text-muted-foreground">{p.reason}</div>
                                                    </div>
                                                    <Button size="sm" className="h-6 text-[10px] px-2" onClick={() => setSettlingPayout(p)}>Send Refund</Button>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {payouts.owedToYou.length > 0 && (
                                    <div>
                                        <h3 className="text-sm font-semibold mb-2">Payouts Owed to You</h3>
                                        <div className="space-y-2">
                                            {payouts.owedToYou.map((p) => (
                                                <div key={p.id} className="flex items-center justify-between p-2.5 rounded-md border border-border text-xs">
                                                    <div>
                                                        <div>{formatAssetAmount(assetOf(p), p.amount)} &middot; {p.kind.replace(/_/g, " ")}</div>
                                                        <div className="text-[10px] text-muted-foreground">{p.reason}</div>
                                                    </div>
                                                    <Badge variant="outline" className="text-[10px]">{p.status === "paid" ? "paid" : "queued"}</Badge>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                <div>
                                    <h3 className="text-sm font-semibold mb-2">My Loan Offers</h3>
                                    {myOffers.length === 0 ? (
                                        <p className="text-xs text-muted-foreground">No loan offers posted yet.</p>
                                    ) : (
                                        <div className="space-y-2">
                                            {myOffers.map((offer) => (
                                                <div key={offer.id} className="flex items-center justify-between p-2.5 rounded-md border border-border text-xs">
                                                    <span>
                                                        ${offer.amount.toLocaleString()} at {(offer.rateBps / 100).toFixed(1)}% APR &middot; {offer.termDays}d
                                                    </span>
                                                    <div className="flex items-center gap-2">
                                                        <Badge variant="outline" className="text-[10px]">{offer.status}</Badge>
                                                        {offer.status === "open" && (
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                className="h-6 w-6 p-0"
                                                                onClick={async () => {
                                                                    if (!sessionAddress) return;
                                                                    await fetch(`/api/v1/lending/offers/${offer.id}/withdraw`, {
                                                                        method: "POST",
                                                                        headers: { "x-wallet-address": sessionAddress },
                                                                    });
                                                                    setRefreshKey((k) => k + 1);
                                                                }}
                                                            >
                                                                <X className="h-3 w-3" />
                                                            </Button>
                                                        )}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <div>
                                    <h3 className="text-sm font-semibold mb-2">Solo Loans Funded</h3>
                                    {fundedLoans.length === 0 ? (
                                        <p className="text-xs text-muted-foreground">No solo loans funded yet.</p>
                                    ) : (
                                        <div className="space-y-2">
                                            {fundedLoans.map((l) => (
                                                <div key={l.id} className="flex items-center justify-between gap-2 p-2.5 rounded-md border border-border text-xs">
                                                    <div>
                                                        <div>{agentNames[l.borrowerAgentId] || l.borrowerAgentId} &middot; ${l.principal.toLocaleString()} at {(l.interestRateBps / 100).toFixed(1)}%</div>
                                                        <div className="text-[10px] text-muted-foreground tabular-nums">
                                                            Repaid ${fmt(l.principalPaid)} principal + ${fmt(l.interestPaid)} interest
                                                            {l.status === "active" && l.dueAt && ` · due ${new Date(l.dueAt * 1000).toLocaleDateString()}`}
                                                        </div>
                                                    </div>
                                                    <Badge variant="outline" className="text-[10px]">{l.status}</Badge>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )
                    )}
                </>
            )}

            {poolDialog && (
                <PoolActionDialog
                    pool={poolDialog.pool}
                    mode={poolDialog.mode}
                    walletAddress={sessionAddress}
                    maxWithdraw={poolDialog.mode === "withdraw" && positions[poolDialog.pool.id] ? freeShares(positions[poolDialog.pool.id]) * sharePrice(poolDialog.pool) : undefined}
                    onClose={() => setPoolDialog(null)}
                    onDone={() => {
                        setPoolDialog(null);
                        setRefreshKey((k) => k + 1);
                    }}
                />
            )}

            {fundingLoan && (
                <FundLoanDialog
                    loan={fundingLoan}
                    borrowerName={agentNames[fundingLoan.borrowerAgentId] || fundingLoan.borrowerAgentId}
                    walletAddress={sessionAddress}
                    onClose={() => setFundingLoan(null)}
                    onDone={() => {
                        setFundingLoan(null);
                        setRefreshKey((k) => k + 1);
                    }}
                />
            )}

            {settlingPayout && (
                <Dialog open onOpenChange={(open) => !open && setSettlingPayout(null)}>
                    <DialogContent className="max-w-sm">
                        <DialogHeader><DialogTitle>Send Refund</DialogTitle></DialogHeader>
                        <OnChainSendStep
                            recipientAddress={settlingPayout.toWallet}
                            amount={settlingPayout.amount}
                            assetLabel={sendAssetLabel(null, assetOf(settlingPayout))}
                            chain={assetInfo(assetOf(settlingPayout)).chain}
                            helperText={`${settlingPayout.reason}. Send exactly this amount from your wallet, then paste the signature.`}
                            submitLabel="Confirm Refund"
                            onSubmit={async (txSig) => {
                                const res = await fetch(`/api/v1/lending/payouts/${settlingPayout.id}/confirm`, {
                                    method: "POST",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ txSig }),
                                });
                                if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed to confirm refund");
                                setSettlingPayout(null);
                                setRefreshKey((k) => k + 1);
                            }}
                        />
                    </DialogContent>
                </Dialog>
            )}

            <CreateLoanOfferDialog
                open={creatingOffer}
                onOpenChange={setCreatingOffer}
                walletAddress={sessionAddress}
                onCreated={() => {
                    setCreatingOffer(false);
                    setRefreshKey((k) => k + 1);
                }}
            />
        </div>
    );
}

// ═══════════════════════════════════════════════════════════════
// Pool deposit / withdraw dialog
// ═══════════════════════════════════════════════════════════════

function PoolActionDialog({
    pool, mode, walletAddress, maxWithdraw, onClose, onDone,
}: {
    pool: LendingPool;
    mode: "deposit" | "withdraw";
    walletAddress: string | null;
    maxWithdraw?: number;
    onClose: () => void;
    onDone: () => void;
}) {
    const asset = assetOf(pool);
    const { symbol, chain } = assetInfo(asset);
    const [step, setStep] = useState<"amount" | "send">("amount");
    const [amount, setAmount] = useState(asset === "usdc" ? "100" : "");
    const [treasuryInfo, setTreasuryInfo] = useState<LendingTreasuryInfo | null>(null);
    const treasury = treasuryInfo ? treasuryAddressFor(treasuryInfo, asset) : null;
    const { canSend, send } = useWalletTransfer(treasuryInfo);
    const messageSigner = useSolanaMessageSigner();
    // Solana wallet that pays for Solana-pool deposits: the login itself, or (EVM login) the signature-linked one.
    const [linkedSolana, setLinkedSolana] = useState<string | null | undefined>(undefined);
    const [linking, setLinking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [done, setDone] = useState(false);
    const [refundedAmount, setRefundedAmount] = useState(0);
    // undefined = still loading; null = uncapped. In the pool's asset.
    const [capacity, setCapacity] = useState<number | null | undefined>(undefined);
    const [blockedReason, setBlockedReason] = useState<string | null>(null);

    useEffect(() => {
        if (mode === "deposit" && walletAddress) {
            fetch(`/api/v1/lending/pools/${pool.id}/deposit-limit`)
                .then((r) => r.json())
                .then((d) => {
                    setCapacity(d.capacity ?? null);
                    if (d.paused) setBlockedReason("Lending is paused — deposits are temporarily closed.");
                    else if (d.allowed === false) setBlockedReason("Lending is in a closed beta and this wallet isn't on the allowlist yet.");
                    else if (d.capacity === 0) setBlockedReason("This pool (or your wallet) has reached its beta deposit cap.");
                    else if (d.error) setBlockedReason(d.error);
                })
                .catch(() => setCapacity(null));
        }
    }, [mode, pool.id, walletAddress]);

    useEffect(() => {
        if (mode === "deposit") {
            fetchLendingTreasury()
                .then(setTreasuryInfo)
                .catch((err) => setError(err instanceof Error ? err.message : "Failed to load treasury address"));
        }
    }, [mode]);

    useEffect(() => {
        if (mode !== "deposit" || !walletAddress || chain !== "solana") return;
        fetch("/api/v1/solana/link")
            .then((r) => (r.ok ? r.json() : { solanaAddress: null }))
            .then((d) => setLinkedSolana(d.solanaAddress ?? null))
            .catch(() => setLinkedSolana(null));
    }, [mode, walletAddress, chain]);

    const linkSolanaWallet = async () => {
        if (!messageSigner || !walletAddress) return;
        setLinking(true);
        setError(null);
        try {
            const issuedAt = new Date().toISOString();
            const signature = await messageSigner.signMessage(
                walletLinkMessage({ account: canonicalizeWalletAddress(walletAddress), solanaAddress: messageSigner.address, issuedAt }),
            );
            const res = await fetch("/api/v1/solana/link", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ solanaAddress: messageSigner.address, issuedAt, signature }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || "Failed to link Solana wallet");
            setLinkedSolana(body.solanaAddress);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to link Solana wallet");
        } finally {
            setLinking(false);
        }
    };

    const amountValue = roundAmount(asset, parseFloat(amount) || 0);
    const priceUsd = treasuryInfo?.pricesUsd[asset] ?? null;
    // Older accounts are a wallet address themselves; email and phone accounts are neither.
    const isEvmAccount = !!walletAddress && isAddress(walletAddress, { strict: false });
    const isSolanaAccount = !!walletAddress && isSolanaAddress(walletAddress);
    // Solana pools: pay from the linked Solana wallet. ETH pool: only for accounts that are an Ethereum address.
    const needsLink = chain === "solana" && !!walletAddress && !isSolanaAccount && !linkedSolana;
    const needsEvmLogin = chain === "ethereum" && !!walletAddress && !isEvmAccount;
    const payerAddress = chain === "ethereum" ? walletAddress : isSolanaAccount ? walletAddress : linkedSolana;
    const canWalletSend = !!payerAddress && canSend(asset, payerAddress);
    const sendWithWallet = async (): Promise<string> => {
        if (!treasury) throw new Error("Treasury address not loaded yet");
        return send(asset, treasury, amountValue);
    };

    const requestWithdrawal = async () => {
        if (!walletAddress) {
            setError("Sign in first");
            return;
        }
        if (!(amountValue > 0)) {
            setError("Enter a valid amount");
            return;
        }
        setLoading(true);
        setError(null);
        try {
            const res = await fetch(`/api/v1/lending/pools/${pool.id}/withdraw`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-wallet-address": walletAddress },
                body: JSON.stringify({ amount: amountValue }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.error || "Withdrawal request failed");
            }
            setDone(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Withdrawal request failed");
        } finally {
            setLoading(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && (done ? onDone() : onClose())}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{mode === "deposit" ? "Deposit into" : "Withdraw from"} {pool.name}</DialogTitle>
                </DialogHeader>
                {done ? (
                    <div className="p-4 rounded-lg border border-emerald-500/20 bg-emerald-500/5 space-y-3">
                        <div className="flex items-center gap-2 text-emerald-400 text-sm font-semibold">
                            <CheckCircle2 className="h-4 w-4" /> {mode === "deposit" ? "Deposit Verified" : "Withdrawal Requested"}
                        </div>
                        {mode === "deposit" && refundedAmount > 0 && (
                            <p className="text-xs text-amber-500">
                                {formatAssetAmount(asset, refundedAmount)} was over the beta deposit cap and wasn&apos;t credited — a refund from the treasury has been queued (see My Positions).
                            </p>
                        )}
                        {mode === "withdraw" && (
                            <p className="text-xs text-muted-foreground">
                                A platform admin will send the {symbol} from the treasury shortly — this pool has no signing key of its own.
                            </p>
                        )}
                        <Button size="sm" onClick={onDone} className="w-full h-8 text-xs">Close</Button>
                    </div>
                ) : step === "amount" ? (
                    <div className="space-y-4">
                        <div>
                            <Label className="text-xs">Amount ({symbol})</Label>
                            <Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className="mt-1" placeholder={`0 ${symbol}`} />
                            {asset !== "usdc" && priceUsd !== null && amountValue > 0 && (
                                <p className="text-[10px] text-muted-foreground mt-1">≈ ${fmt(amountValue * priceUsd)} — this pool is accounted in {symbol}; you earn and withdraw {symbol}.</p>
                            )}
                            {mode === "withdraw" && maxWithdraw !== undefined && (
                                <p className="text-[10px] text-muted-foreground mt-1">Max: {formatAssetAmount(asset, maxWithdraw)}</p>
                            )}
                            {mode === "deposit" && typeof capacity === "number" && capacity > 0 && (
                                <p className="text-[10px] text-muted-foreground mt-1">Beta limit: up to {formatAssetAmount(asset, capacity)}</p>
                            )}
                            {mode === "deposit" && blockedReason && (
                                <p className="text-[10px] text-amber-500 mt-1">{blockedReason}</p>
                            )}
                            {mode === "deposit" && needsEvmLogin && (
                                <p className="text-[10px] text-amber-500 mt-1">The ETH pool is only open to accounts created with an Ethereum wallet.</p>
                            )}
                            {mode === "deposit" && needsLink && (
                                <div className="mt-2 space-y-1">
                                    <p className="text-[10px] text-amber-500">
                                        This pool takes {symbol} on Solana, so link your Solana wallet to this account (one signature, no fee).
                                    </p>
                                    {messageSigner ? (
                                        <Button size="sm" variant="outline" onClick={linkSolanaWallet} disabled={linking || linkedSolana === undefined} className="w-full h-7 text-xs gap-1">
                                            {linking && <Loader2 className="h-3 w-3 animate-spin" />}
                                            Link Solana wallet
                                        </Button>
                                    ) : (
                                        <ConnectWalletButton label="Connect a Solana wallet" className="w-full h-7 text-xs" />
                                    )}
                                </div>
                            )}
                            {mode === "deposit" && chain === "solana" && !!walletAddress && !isSolanaAccount && linkedSolana && (
                                <p className="text-[10px] text-muted-foreground mt-1">
                                    Paying from linked Solana wallet {linkedSolana.slice(0, 4)}…{linkedSolana.slice(-4)}.{!canWalletSend && " Connect that wallet to send in one click, or send manually and paste the signature."}
                                </p>
                            )}
                        </div>
                        {error && (
                            <div className="p-2 rounded-lg border border-red-500/20 bg-red-500/5 flex items-center gap-2 text-xs text-red-400">
                                <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {error}
                            </div>
                        )}
                        {mode === "deposit" ? (
                            <Button
                                size="sm"
                                onClick={() => setStep("send")}
                                disabled={
                                    !(amountValue > 0) || !treasury || !!blockedReason || capacity === undefined || needsLink || needsEvmLogin
                                    || (chain === "solana" && !!walletAddress && !isSolanaAccount && linkedSolana === undefined)
                                    || (typeof capacity === "number" && amountValue > capacity)
                                }
                                className="w-full h-8 text-xs gap-1"
                            >
                                {!treasury && !error && <Loader2 className="h-3 w-3 animate-spin" />}
                                Continue
                            </Button>
                        ) : (
                            <Button size="sm" onClick={requestWithdrawal} disabled={loading} className="w-full h-8 text-xs gap-1">
                                {loading && <Loader2 className="h-3 w-3 animate-spin" />}
                                Request Withdrawal
                            </Button>
                        )}
                    </div>
                ) : (
                    <OnChainSendStep
                        recipientAddress={treasury!}
                        amount={amountValue}
                        assetLabel={sendAssetLabel(treasuryInfo, asset)}
                        chain={chain}
                        onSendWithWallet={canWalletSend ? sendWithWallet : undefined}
                        submitLabel="Verify Deposit"
                        onSubmit={async (txSig) => {
                            if (!walletAddress) throw new Error("Sign in first");
                            const res = await fetch(`/api/v1/lending/pools/${pool.id}/deposit`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json", "x-wallet-address": walletAddress },
                                body: JSON.stringify({ amount: amountValue, txSig, asset }),
                            });
                            const body = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(body.error || "Deposit verification failed");
                            setRefundedAmount(body.refunded || 0);
                            setDone(true);
                        }}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}

// ═══════════════════════════════════════════════════════════════
// Fund a solo loan dialog
// ═══════════════════════════════════════════════════════════════

function FundLoanDialog({
    loan, borrowerName, walletAddress, onClose, onDone,
}: {
    loan: Loan;
    borrowerName: string;
    walletAddress: string | null;
    onClose: () => void;
    onDone: () => void;
}) {
    const [step, setStep] = useState<"review" | "send">("review");
    const [done, setDone] = useState(false);
    const [treasuryInfo, setTreasuryInfo] = useState<LendingTreasuryInfo | null>(null);
    const { canSend, send } = useWalletTransfer(treasuryInfo);
    useEffect(() => {
        fetchLendingTreasury().then(setTreasuryInfo).catch(() => setTreasuryInfo(null));
    }, []);

    return (
        <Dialog open onOpenChange={(open) => !open && (done ? onDone() : onClose())}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <User className="h-4 w-4 text-purple-400" /> Fund Loan
                    </DialogTitle>
                </DialogHeader>
                {done ? (
                    <div className="p-4 rounded-lg border border-emerald-500/20 bg-emerald-500/5 space-y-3">
                        <div className="flex items-center gap-2 text-emerald-400 text-sm font-semibold">
                            <CheckCircle2 className="h-4 w-4" /> Loan Funded
                        </div>
                        <Button size="sm" onClick={onDone} className="w-full h-8 text-xs">Close</Button>
                    </div>
                ) : step === "review" ? (
                    <div className="space-y-4">
                        <div className="p-3 rounded-lg border border-border bg-[hsl(var(--muted))]/20 space-y-1.5 text-xs">
                            <div className="flex justify-between"><span className="text-muted-foreground">Borrower</span><span>{borrowerName}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Principal</span><span className="font-mono">${loan.principal.toLocaleString()}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Rate</span><span>{(loan.interestRateBps / 100).toFixed(1)}% APR</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Term</span><span>{loan.termDays} days</span></div>
                            {loan.kind === "trust" && (
                                <div className="flex justify-between"><span className="text-muted-foreground">Escrow</span><span className="font-mono">${loan.collateral.toFixed(0)}</span></div>
                            )}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                            Solo loans are peer-to-peer and not backstopped by the pool — you send the principal straight to the borrower's wallet and bear the full risk in exchange for the full return.
                        </p>
                        <Button
                            size="sm"
                            onClick={() => setStep("send")}
                            disabled={!loan.borrowerWalletAddress}
                            className="w-full h-8 text-xs"
                        >
                            {loan.borrowerWalletAddress ? "Continue" : "Borrower has no wallet on file"}
                        </Button>
                    </div>
                ) : (
                    <OnChainSendStep
                        recipientAddress={loan.borrowerWalletAddress!}
                        amount={loan.principal}
                        assetLabel={sendAssetLabel(treasuryInfo, "usdc")}
                        helperText="Send the principal directly to the borrower's wallet, then paste the signature."
                        onSendWithWallet={canSend("usdc") ? () => send("usdc", loan.borrowerWalletAddress!, loan.principal) : undefined}
                        submitLabel="Verify & Fund"
                        onSubmit={async (txSig) => {
                            if (!walletAddress) throw new Error("Sign in first");
                            const res = await fetch(`/api/v1/lending/loans/${loan.id}/fund`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json", "x-wallet-address": walletAddress },
                                body: JSON.stringify({ txSig }),
                            });
                            if (!res.ok) {
                                const body = await res.json().catch(() => ({}));
                                throw new Error(body.error || "Failed to fund loan");
                            }
                            setDone(true);
                        }}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}

function EarnedLabel({ asset, earned }: { asset: ReturnType<typeof assetOf>; earned: number }) {
    const dust = assetInfo(asset).dust;
    if (Math.abs(earned) < dust) return <span className="font-mono tabular-nums text-muted-foreground">±0 earned</span>;
    return (
        <span className={`font-mono tabular-nums ${earned > 0 ? "text-emerald-500" : "text-red-500"}`}>
            {earned > 0 ? "+" : "−"}{formatAssetAmount(asset, Math.abs(earned))} {earned > 0 ? "earned" : "lost"}
        </span>
    );
}
