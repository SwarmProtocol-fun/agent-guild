/**
 * Wallet access for app code. Reads whatever the crypto-wallet mod publishes
 * (see components/wallet-mod-host.tsx); without the mod every hook reports
 * "no wallet". For who is signed in, use useSessionAccount or useAuthAddress.
 */
"use client";

import { createContext, useContext } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { EvmSender, SolanaMessageSigner, SolanaSender, SolanaSigner, WalletSnapshot, WalletState } from "./types";

export type { EvmChainParams, EvmSender, SolanaMessageSigner, SolanaSender, SolanaSigner, WalletSnapshot, WalletState, WalletStatus } from "./types";

export const WALLET_MOD_ID = "crypto-wallet";

export const WalletContext = createContext<WalletSnapshot | null>(null);

const NO_WALLET: WalletState = { address: null, chainId: null, status: "disconnected" };

/** The running wallet, or null when the mod isn't installed or is still loading. */
export const useWalletSnapshot = (): WalletSnapshot | null => useContext(WalletContext);
export const useWallet = (): WalletState => useContext(WalletContext) ?? NO_WALLET;
export const useSolanaSender = (): SolanaSender | null => useContext(WalletContext)?.solanaSender ?? null;
export const useSolanaMessageSigner = (): SolanaMessageSigner | null => useContext(WalletContext)?.solanaMessageSigner ?? null;
export const useEvmSender = (): EvmSender | null => useContext(WalletContext)?.evmSender ?? null;

/** Signing for our Solana program. `available` is false when there's no wallet that could ever do it. */
export function useSolanaProgramWallet(): { available: boolean; signer: SolanaSigner | null; connect: () => void } {
  const wallet = useContext(WalletContext);
  return {
    available: wallet?.supportsSolanaPrograms ?? false,
    signer: wallet?.solanaSigner ?? null,
    connect: () => wallet?.connect(),
  };
}

/** Opens the wallet picker, or links to the mod when it isn't installed. */
export function ConnectWalletButton({ label = "Connect wallet", className }: { label?: string; className?: string }) {
  const wallet = useContext(WalletContext);
  if (!wallet) {
    return <Button asChild variant="outline" className={className}><Link href={`/market/${WALLET_MOD_ID}`}>Get the Crypto Wallet mod</Link></Button>;
  }
  return <Button className={className} disabled={wallet.status === "connecting"} onClick={wallet.connect}>{label}</Button>;
}

/** localStorage the wallet SDKs use to reconnect by themselves. */
const STORAGE_PREFIXES = ["walletName", "solana-wallet-adapter", "wagmi.", "@appkit", "@w3m", "wc@2", "WALLETCONNECT", "walletConnect"];

/** Forget the connected wallet, so it doesn't reconnect for the next person who signs in here. */
export function clearWalletStorage(): number {
  try {
    const keys = Object.keys(localStorage).filter((k) => STORAGE_PREFIXES.some((p) => k.startsWith(p)));
    keys.forEach((k) => localStorage.removeItem(k));
    return keys.length;
  } catch {
    return 0; // localStorage unavailable
  }
}
