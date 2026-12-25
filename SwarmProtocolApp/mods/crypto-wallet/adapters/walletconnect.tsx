/**
 * WalletConnect (Reown AppKit): EVM and Solana wallets through one modal.
 *
 * Off by default because it depends on Reown's service. Turn it on with
 * NEXT_PUBLIC_WALLET_PROVIDER=walletconnect and NEXT_PUBLIC_REOWN_PROJECT_ID
 * (free at https://cloud.reown.com).
 */
"use client";

import { useEffect } from "react";
import { defineChain, toHex, type EIP1193Provider } from "viem";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { SolanaAdapter } from "@reown/appkit-adapter-solana/react";
import {
  createAppKit,
  useAppKit,
  useAppKitAccount,
  useAppKitNetwork,
  useAppKitProvider,
  useDisconnect as useAppKitDisconnect,
} from "@reown/appkit/react";
import type { AppKitNetwork } from "@reown/appkit/networks";
import { solanaDevnet } from "@reown/appkit/networks";
import type { Provider as SolanaProvider } from "@reown/appkit-utils/solana";
import { PhantomWalletAdapter, SolflareWalletAdapter } from "@solana/wallet-adapter-wallets";
import { CHAIN_CONFIGS } from "@/lib/chains";
import type { EvmChainParams, EvmSender, SolanaMessageSigner, SolanaSender, WalletRuntimeProps, WalletStatus } from "@/lib/wallet/types";
import { parseWalletIds } from "./wallet-ids";

const projectId = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID;

// EVM chains registered with AppKit. Sepolia (ETH lending pool) and Tempo
// (settlement payouts) are here because embedded (email/social) wallets refuse
// raw wallet_switchEthereumChain and can only move to networks AppKit knows;
// see useEvmSender.
const WALLET_EVM_CHAINS = ["ethereum", "hyperliquid", "sepolia", "tempo"] as const;
const evmNetworks = WALLET_EVM_CHAINS
  .map((key) => CHAIN_CONFIGS[key])
  .filter((c) => c && c.chainId > 0)
  .map((c) =>
    defineChain({
      id: c.chainId,
      name: c.name,
      nativeCurrency: c.nativeCurrency,
      rpcUrls: { default: { http: [c.rpc] } },
      blockExplorers: { default: { name: c.explorer.name, url: c.explorer.baseUrl } },
    }),
  ) as unknown as [AppKitNetwork, ...AppKitNetwork[]];

// Solana Devnet only, like the rest of the app (chains.ts's `solana` entry).
const networks = [...evmNetworks, solanaDevnet] as unknown as [AppKitNetwork, ...AppKitNetwork[]];

// Wallets pinned to the top of the connect modal (e.g. Tangem, which is
// WalletConnect-only). Set NEXT_PUBLIC_FEATURED_WALLET_IDS to a comma-separated
// list of WalletConnect Explorer IDs.
const featured = parseWalletIds(process.env.NEXT_PUBLIC_FEATURED_WALLET_IDS);
if (featured.invalid.length > 0) {
  console.warn(
    `[wallet] Ignoring invalid NEXT_PUBLIC_FEATURED_WALLET_IDS entries (expected 64-char hex Explorer IDs): ${featured.invalid.join(", ")}`,
  );
}

const wagmiAdapter = new WagmiAdapter({
  projectId: projectId || "unconfigured",
  networks: evmNetworks,
  ssr: false,
});

// Cast: @reown/appkit-adapter-solana nests its own copy of
// @solana/wallet-adapter-base (0.9.27) instead of deduping against the root
// one (0.9.28) that PhantomWalletAdapter/SolflareWalletAdapter are built
// against — same shape, two structurally-distinct TS types. Runtime-safe.
const solanaAdapter = new SolanaAdapter({
  wallets: [new PhantomWalletAdapter(), new SolflareWalletAdapter()] as unknown as NonNullable<ConstructorParameters<typeof SolanaAdapter>[0]>["wallets"],
});

if (projectId) {
  createAppKit({
    adapters: [wagmiAdapter, solanaAdapter],
    projectId,
    networks,
    defaultNetwork: evmNetworks[0],
    metadata: {
      name: "Swarm Protocol",
      description: "Enterprise AI fleet orchestration",
      url: window.location.origin,
      icons: [`${window.location.origin}/logo.png`],
    },
    ...(featured.ids.length > 0 ? { featuredWalletIds: featured.ids } : {}),
    features: { analytics: false },
  });
} else {
  console.warn("[wallet] NEXT_PUBLIC_REOWN_PROJECT_ID is not set, so WalletConnect is unavailable. Get one at https://cloud.reown.com.");
}

// Shape of AppKit's Solana WalletConnect provider internals we rely on.
interface WalletConnectSolanaProvider {
  session?: { namespaces?: Record<string, { accounts?: string[] }> };
  provider?: { request: (args: { method: string; params: unknown }, chainId?: string) => Promise<unknown> };
  chains?: { id: string | number }[];
  getActiveChain?: () => { id: string | number } | undefined;
  internalRequest?: (method: string, params: unknown) => Promise<unknown>;
}

const routedProviders = new WeakSet<object>();

/**
 * AppKit's Solana WalletConnect provider sends every request (signMessage,
 * signTransaction, sendTransaction, …) to the *active* AppKit Solana network
 * — Devnet here. Mobile wallets usually approve only mainnet, so Devnet isn't
 * in the session, the chain resolves to undefined, and WalletConnect falls
 * back to its default eip155:1: "solana_signMessage does not exist".
 *
 * Signatures are cluster-agnostic (ed25519 over the message / tx bytes, and
 * sendTransaction broadcasts through the app's own devnet Connection), so
 * when the active network isn't approved, route to the session's Solana
 * chain instead. Non-WalletConnect providers are returned untouched.
 */
export function routeSolanaToSessionChain<T>(provider: T): T {
  const wc = provider as unknown as WalletConnectSolanaProvider;
  if (!wc || typeof wc.internalRequest !== "function" || !wc.provider || routedProviders.has(wc)) return provider;
  const original = wc.internalRequest.bind(wc);
  wc.internalRequest = (method, params) => {
    const active = wc.getActiveChain?.();
    if (active && wc.chains?.some((c) => c.id === active.id)) return original(method, params);
    const account = wc.session?.namespaces?.solana?.accounts?.[0];
    if (!account) return original(method, params);
    return wc.provider!.request({ method, params }, account.split(":").slice(0, 2).join(":"));
  };
  routedProviders.add(wc);
  return provider;
}

async function signSolanaMessage(provider: SolanaProvider, message: string): Promise<string> {
  const signature = await routeSolanaToSessionChain(provider).signMessage(new TextEncoder().encode(message));
  return Buffer.from(signature).toString("base64");
}

function useSolanaSender(): SolanaSender | null {
  const { address, isConnected } = useAppKitAccount({ namespace: "solana" });
  const { walletProvider } = useAppKitProvider<SolanaProvider>("solana");
  if (!isConnected || !address || !walletProvider) return null;
  return {
    address,
    sendTransaction: (tx, connection) => routeSolanaToSessionChain(walletProvider).sendTransaction(tx, connection),
  };
}

function useSolanaMessageSigner(): SolanaMessageSigner | null {
  const { address, isConnected } = useAppKitAccount({ namespace: "solana" });
  const { walletProvider } = useAppKitProvider<SolanaProvider>("solana");
  if (!isConnected || !address || !walletProvider) return null;
  return {
    address,
    signMessage: (message) => signSolanaMessage(walletProvider, message),
  };
}

// Talks to the EIP-1193 provider directly so the target chain (e.g. Sepolia
// for the ETH lending pool) needn't be one of the modal's selectable networks.
// Embedded (email/social) wallets are the exception: their secure iframe
// rejects wallet_switchEthereumChain ("Requested RPC call is not allowed"),
// so they switch through AppKit, which only knows WALLET_EVM_CHAINS.
function useEvmSender(): EvmSender | null {
  const { address, isConnected, embeddedWalletInfo } = useAppKitAccount({ namespace: "eip155" });
  const { walletProvider } = useAppKitProvider<EIP1193Provider>("eip155");
  const { switchNetwork } = useAppKitNetwork();
  if (!isConnected || !address || !walletProvider) return null;
  const ensureChain = async (chain: EvmChainParams) => {
    if (Number(await walletProvider.request({ method: "eth_chainId" })) === chain.chainId) return;
    if (embeddedWalletInfo) {
      const network = evmNetworks.find((n) => Number(n.id) === chain.chainId);
      if (!network) throw new Error(`Your email/social wallet can't switch to ${chain.name}. Connect an external wallet (e.g. MetaMask) to pay on this network.`);
      await switchNetwork(network);
      return;
    }
    await switchOrAddChain(walletProvider, chain);
  };
  return {
    address,
    sendNativeTransfer: async ({ to, valueWei, chainId }) => {
      await ensureChain(chainParamsFor(chainId));
      return walletProvider.request({
        method: "eth_sendTransaction",
        params: [{ from: address as `0x${string}`, to: to as `0x${string}`, value: toHex(valueWei) }],
      });
    },
    sendContractCall: async ({ to, data, chain }) => {
      await ensureChain(chain);
      return walletProvider.request({
        method: "eth_sendTransaction",
        params: [{ from: address as `0x${string}`, to: to as `0x${string}`, data }],
      });
    },
  };
}

/** EIP-3085 params for a registry chain id (falls back to a bare id for unknown chains). */
function chainParamsFor(chainId: number): EvmChainParams {
  const c = Object.values(CHAIN_CONFIGS).find((cfg) => cfg.chainId === chainId);
  if (!c) return { chainId, name: `chain ${chainId}`, nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrl: "" };
  return { chainId, name: c.name, nativeCurrency: c.nativeCurrency, rpcUrl: c.rpc, explorerUrl: c.explorer.baseUrl };
}

/** Switch to `chain`; if the wallet has never seen it (EIP-3085 code 4902), add it and switch. */
async function switchOrAddChain(provider: EIP1193Provider, chain: EvmChainParams) {
  const id = toHex(chain.chainId);
  if (Number(await provider.request({ method: "eth_chainId" })) === chain.chainId) return;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: id }] });
  } catch (err) {
    const code = (err as { code?: number; data?: { originalError?: { code?: number } } }).code
      ?? (err as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    if (code !== 4902) throw err;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId: id,
        chainName: chain.name,
        nativeCurrency: chain.nativeCurrency,
        rpcUrls: [chain.rpcUrl],
        blockExplorerUrls: chain.explorerUrl ? [chain.explorerUrl] : undefined,
      }],
    });
  }
}

function toStatus(status: string | undefined): WalletStatus {
  return status === "connected" ? "connected" : status === "connecting" || status === "reconnecting" ? "connecting" : "disconnected";
}

function Publish({ onChange }: WalletRuntimeProps) {
  const { open } = useAppKit();
  const { disconnect } = useAppKitDisconnect();
  const { caipNetwork } = useAppKitNetwork();
  const evm = useAppKitAccount({ namespace: "eip155" });
  const solana = useAppKitAccount({ namespace: "solana" });
  const solanaSender = useSolanaSender();
  const solanaMessageSigner = useSolanaMessageSigner();
  const evmSender = useEvmSender();

  // Show the active network's account; a wallet on only one chain family shows that one.
  const onSolana = solana.isConnected && (caipNetwork?.chainNamespace === "solana" || !evm.isConnected);
  const account = onSolana ? solana : evm;

  // Every render: this component only re-renders when AppKit's state changes,
  // and the senders above close over that state.
  useEffect(() => {
    onChange({
      address: (account.isConnected && account.address) || null,
      chainId: !account.isConnected ? null : onSolana ? 0 : Number(caipNetwork?.id) || null,
      status: toStatus(account.status),
      connect: () => void open(),
      disconnect: () => disconnect(),
      // Program transactions have only been exercised with the direct Solana adapter.
      supportsSolanaPrograms: false,
      solanaSigner: null,
      solanaSender,
      solanaMessageSigner,
      evmSender,
    });
  });

  return null;
}

const queryClient = new QueryClient();

export default function WalletConnectRuntime({ onChange }: WalletRuntimeProps) {
  if (!projectId) return null; // AppKit's hooks throw until createAppKit has run
  return (
    <WagmiProvider config={wagmiAdapter.wagmiConfig}>
      <QueryClientProvider client={queryClient}><Publish onChange={onChange} /></QueryClientProvider>
    </WagmiProvider>
  );
}
