"use client";

import { lazy, memo, Suspense, useState } from "react";
import { defineClientMod } from "@agent-guild/sdk";
import { Button } from "@/components/ui/button";
import { ConnectWalletButton, useWalletSnapshot } from "@/lib/wallet";
import type { WalletRuntimeProps } from "@/lib/wallet/types";

const usesReown = process.env.NEXT_PUBLIC_WALLET_PROVIDER === "walletconnect";
const reownMissing = usesReown && !process.env.NEXT_PUBLIC_REOWN_PROJECT_ID;

// Loaded on demand so only the chosen wallet SDK is ever downloaded or run.
const Adapter = usesReown ? lazy(() => import("./adapters/walletconnect")) : lazy(() => import("./adapters/solana"));

// memo: publishing a snapshot re-renders the host, which must not re-render the
// adapter, or it would publish again forever.
const WalletRuntime = memo(function WalletRuntime({ onChange }: WalletRuntimeProps) {
  return <Suspense><Adapter onChange={onChange} /></Suspense>;
});

function WalletPanel() {
  const wallet = useWalletSnapshot();
  const [copied, setCopied] = useState(false);

  const copy = async (address: string) => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <div className="max-w-xl space-y-6 p-6">
      <div>
        <h1 className="text-xl font-semibold">Crypto Wallet</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Connect a wallet to pay into gig escrow, fund lending pools and receive identity NFTs.
          It isn&apos;t used to sign in, and disconnecting it won&apos;t sign you out.
        </p>
      </div>
      {reownMissing ? (
        <p className="text-sm text-muted-foreground">WalletConnect needs NEXT_PUBLIC_REOWN_PROJECT_ID to be set on this deployment.</p>
      ) : !wallet ? (
        <p className="text-sm text-muted-foreground">Loading wallet…</p>
      ) : wallet.address ? (
        <div className="space-y-4 rounded-lg border border-border p-4">
          <div>
            <p className="text-sm text-muted-foreground">Connected wallet</p>
            <p className="break-all font-mono text-sm">{wallet.address}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => copy(wallet.address!)}>{copied ? "Copied" : "Copy address"}</Button>
            <Button variant="outline" size="sm" onClick={() => void wallet.disconnect()}>Disconnect</Button>
          </div>
        </div>
      ) : (
        <ConnectWalletButton />
      )}
    </div>
  );
}

export default defineClientMod({ panels: { wallet: WalletPanel }, wallet: WalletRuntime });
