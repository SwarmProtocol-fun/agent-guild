/**
 * Direct Solana wallets (Phantom, Solflare) via @solana/wallet-adapter-react.
 * Talks to the browser extension itself, so it needs no third-party service.
 * This is the default adapter.
 */
"use client";

import { useEffect, useMemo } from "react";
import { ConnectionProvider, WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { WalletModalProvider, useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter, SolflareWalletAdapter } from "@solana/wallet-adapter-wallets";
import "@solana/wallet-adapter-react-ui/styles.css";
import { SOLANA_RPC_URL } from "@/lib/solana/client";
import type { WalletRuntimeProps } from "@/lib/wallet/types";

function Publish({ onChange }: WalletRuntimeProps) {
  const wallet = useWallet();
  const { setVisible } = useWalletModal();

  useEffect(() => {
    const { publicKey, connected, connecting, signMessage, signTransaction, signAllTransactions, sendTransaction, disconnect } = wallet;
    const key = connected ? publicKey : null;
    const address = key?.toBase58() ?? null;
    onChange({
      address,
      chainId: key ? 0 : null,
      status: key ? "connected" : connecting ? "connecting" : "disconnected",
      connect: () => setVisible(true),
      disconnect,
      supportsSolanaPrograms: true,
      solanaSigner: key && signTransaction ? { publicKey: key, signTransaction, signAllTransactions } : null,
      solanaSender: address ? { address, sendTransaction: (tx, connection) => sendTransaction(tx, connection) } : null,
      solanaMessageSigner: address && signMessage
        ? { address, signMessage: async (m) => Buffer.from(await signMessage(new TextEncoder().encode(m))).toString("base64") }
        : null,
      evmSender: null,
    });
  }, [wallet, setVisible, onChange]);

  return null;
}

export default function SolanaRuntime({ onChange }: WalletRuntimeProps) {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={SOLANA_RPC_URL}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider><Publish onChange={onChange} /></WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
