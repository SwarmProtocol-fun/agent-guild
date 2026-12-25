/**
 * Runs the crypto-wallet mod for orgs that installed it and shares its wallet
 * with the dashboard. The runtime sits beside the page, not around it, so
 * installing, loading or crashing it never remounts what the user is doing.
 */
"use client";

import { Component, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useOrg } from "@/contexts/OrgContext";
import { clientMods } from "@/lib/mods/generated/client";
import { getOwnedItems } from "@/lib/skills";
import { WALLET_MOD_ID, WalletContext, type WalletSnapshot } from "@/lib/wallet";
import type { WalletRuntimeProps } from "@/lib/wallet/types";

class SilentBoundary extends Component<{ children: ReactNode; onError: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: Error) {
    console.error("[wallet] Wallet mod crashed:", err);
    this.props.onError();
  }
  render() { return this.state.failed ? null : this.props.children; }
}

function useWalletModInstalled(orgId: string | undefined): boolean {
  const [installedFor, setInstalledFor] = useState<string | null>(null);
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    const check = () =>
      getOwnedItems(orgId)
        .then((items) => {
          if (!cancelled) setInstalledFor(items.some((i) => i.skillId === WALLET_MOD_ID && i.enabled) ? orgId : null);
        })
        .catch((err) => console.error("[wallet] Couldn't check whether the wallet mod is installed:", err));
    check();
    window.addEventListener("agent-guild-inventory-changed", check);
    return () => {
      cancelled = true;
      window.removeEventListener("agent-guild-inventory-changed", check);
    };
  }, [orgId]);
  return !!orgId && installedFor === orgId;
}

export function WalletModHost({ children }: { children: ReactNode }) {
  const { currentOrg } = useOrg();
  const installed = useWalletModInstalled(currentOrg?.id);
  const [Runtime, setRuntime] = useState<ComponentType<WalletRuntimeProps> | null>(null);
  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);

  useEffect(() => {
    if (!installed) return;
    let cancelled = false;
    clientMods[WALLET_MOD_ID]?.()
      .then((mod) => { if (!cancelled) setRuntime(() => mod.default.wallet ?? null); })
      .catch((err) => console.error("[wallet] Wallet mod failed to load:", err));
    return () => {
      cancelled = true;
      setSnapshot(null);
    };
  }, [installed]);

  return (
    <WalletContext.Provider value={installed ? snapshot : null}>
      {children}
      {installed && Runtime && (
        <SilentBoundary onError={() => setSnapshot(null)}><Runtime onChange={setSnapshot} /></SilentBoundary>
      )}
    </WalletContext.Provider>
  );
}
