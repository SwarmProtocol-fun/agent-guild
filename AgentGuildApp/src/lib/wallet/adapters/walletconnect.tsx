/**
 * Unified WalletConnect adapter (Reown AppKit + wagmi + Solana).
 *
 * One AppKit modal for everything: EVM chains, Tangem (WalletConnect-only,
 * pinned via featuredWalletIds), and Solana wallets (Phantom/Solflare) —
 * two AppKit adapters (`wagmiAdapter` for the `eip155` namespace,
 * `solanaAdapter` for the `solana` namespace) registered on one
 * `createAppKit` call, per Reown's multichain pattern.
 *
 * Needs NEXT_PUBLIC_REOWN_PROJECT_ID (free at https://cloud.reown.com).
 * Without it the provider renders children and the connect button is
 * disabled, so the rest of the app still boots.
 */
"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { defineChain, toHex, type EIP1193Provider } from "viem";
import { WagmiProvider, useAccount, useSignMessage as useWagmiSignMessage } from "wagmi";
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
import { ConnectionProvider, WalletProvider as SolanaWalletProviderBase } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import { Button } from "@/components/ui/button";
import { CHAIN_CONFIGS } from "@/lib/chains";
import { SOLANA_RPC_URL } from "@/lib/solana/client";
import type { WalletAdapter, ConnectButtonProps, WalletState, WalletStatus, SolanaSender, SolanaMessageSigner, EvmSender, EvmChainParams } from "../types";
import { parseWalletIds } from "./wallet-ids";

const projectId = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID;

// EVM chains registered with AppKit. Ethereum first: it's the network the
// embedded wallet switches to for its EVM login account (EmbeddedEvmSync).
// Sepolia (ETH lending pool) and Tempo (settlement payouts) are here because
// embedded (email/social) wallets refuse raw wallet_switchEthereumChain and
// can only move to networks AppKit knows — see useEvmSender. The account
// menu is ours, so users never see AppKit's network picker anyway.
// Other registry chains (Base, Avalanche, …) are still used server-side and by
// the crypto checkout, which talks to the injected wallet directly.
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

// Solana Devnet only — matches this app's existing devnet-only Solana setup
// (chains.ts's `solana` entry). Not overriding its RPC: AppKit's own hosted
// endpoint is what the modal itself uses for balance lookups etc.; this
// app's SIWE verification for Solana never makes an RPC call (Ed25519
// signatures are verified locally — see lib/auth/siwe.ts), so there's
// nothing here that depends on which devnet RPC is used.
const networks = [...evmNetworks, solanaDevnet] as unknown as [AppKitNetwork, ...AppKitNetwork[]];

// The chain the user logs in with: whichever namespace is active in AppKit
// (toggled from the account menu). The choice is remembered under a key that
// clearWalletStorage doesn't purge, so it survives disconnect/reconnect —
// embedded (email/social) wallets connect the namespace active at sign-in.
// EVM is the fallback — Ethereum login is the most reliable across wallets;
// users can switch to Solana from the account menu (identity NFTs, escrow and
// lending still settle there via the Solana account).
type LoginNamespace = "eip155" | "solana";
const LOGIN_CHAIN_KEY = "agentguild.loginChain";
function readLoginChainPref(): LoginNamespace {
  try {
    return localStorage.getItem(LOGIN_CHAIN_KEY) === "solana" ? "solana" : "eip155";
  } catch {
    return "eip155";
  }
}
function writeLoginChainPref(ns: LoginNamespace) {
  try {
    localStorage.setItem(LOGIN_CHAIN_KEY, ns);
  } catch {
    // localStorage unavailable — preference just isn't remembered.
  }
}
const networkFor = (ns: LoginNamespace) => (ns === "eip155" ? evmNetworks[0] : solanaDevnet);
const defaultNetwork = networkFor(typeof window !== "undefined" ? readLoginChainPref() : "eip155");

// AppKit restores the last active network from storage and ignores
// `defaultNetwork`, so browsers left on Solana Devnet would keep logging in
// with Solana. Unless the user picked Solana in the account menu, start them
// on EVM — the login path (personal_sign) that works across wallets.
const APPKIT_NETWORK_KEY = "@appkit/active_caip_network_id";
const APPKIT_NAMESPACE_KEY = "@appkit/active_namespace";
export function resetStoredNetworkToLoginChain() {
  try {
    if (readLoginChainPref() !== "eip155") return;
    if (!localStorage.getItem(APPKIT_NETWORK_KEY)?.startsWith("solana:")) return;
    localStorage.setItem(APPKIT_NETWORK_KEY, `eip155:${evmNetworks[0].id}`);
    localStorage.setItem(APPKIT_NAMESPACE_KEY, "eip155");
  } catch {
    // localStorage unavailable — AppKit falls back to defaultNetwork anyway.
  }
}
if (typeof window !== "undefined") resetStoredNetworkToLoginChain();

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

// The AppKit instance, or undefined when unconfigured.
let appKit: Pick<ReturnType<typeof createAppKit>, "isOpen" | "subscribeState"> | undefined;

if (projectId) {
  const origin = typeof window !== "undefined"
    ? window.location.origin
    : `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || "agent-guild.com"}`;
  appKit = createAppKit({
    adapters: [wagmiAdapter, solanaAdapter],
    projectId,
    networks,
    defaultNetwork,
    metadata: {
      name: "Agent Guild",
      description: "Enterprise AI fleet orchestration",
      url: origin,
      icons: [`${origin}/logo.png`],
    },
    ...(featured.ids.length > 0 ? { featuredWalletIds: featured.ids } : {}),
    // Embedded (email/social) wallets keep AppKit's default smart account on
    // EVM: existing users' accounts are keyed to it. Networks without smart
    // accounts (Tempo, Hyperliquid) fall back to the EOA — useLoginAccount
    // pins the login to the smart account so that switch doesn't change who
    // is signed in.
    features: { analytics: false },
  });
} else {
  console.warn(
    "⚠️ NEXT_PUBLIC_REOWN_PROJECT_ID is not set. Wallet connect will be unavailable. " +
    "Get a project ID at https://cloud.reown.com.",
  );
}

// Solana-program components (agent registration, gig escrow, useAgentGuildWrite)
// call @solana/wallet-adapter-react hooks directly, which throw without a
// WalletProvider ancestor — so mount one here too, alongside AppKit.
//
// With ssr: false (kept: ssr: true also turns off wagmi's EIP-6963 wallet
// discovery), wagmi's Hydrate calls reconnect() on *every* render of
// WagmiProvider, updating its store mid-render ("Cannot update a component
// while rendering Hydrate") and restarting reconnects. So the provider tree is
// built once and the app is passed in through context: re-renders here only
// reach <ProviderChildren>, never WagmiProvider.
const ProviderChildrenContext = createContext<ReactNode>(null);
function ProviderChildren() {
  return <>{useContext(ProviderChildrenContext)}</>;
}

function Provider({ children }: { children: ReactNode }) {
  const tree = useMemo(() => (
    <WagmiProvider config={wagmiAdapter.wagmiConfig}>
      <QueryClientProvider client={new QueryClient()}>
        <ConnectionProvider endpoint={SOLANA_RPC_URL}>
          <SolanaWalletProviderBase wallets={[new PhantomWalletAdapter(), new SolflareWalletAdapter()]} autoConnect>
            <WalletModalProvider><ProviderChildren /></WalletModalProvider>
          </SolanaWalletProviderBase>
        </ConnectionProvider>
      </QueryClientProvider>
    </WagmiProvider>
  ), []);
  return <ProviderChildrenContext.Provider value={children}>{tree}</ProviderChildrenContext.Provider>;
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

/** Longest we hold a signature request waiting for the modal to close. */
export const MODAL_CLOSE_WAIT_MS = 10_000;

/**
 * Resolves once the AppKit modal is closed (or after MODAL_CLOSE_WAIT_MS).
 *
 * Auto-login asks for a signature the moment an email/social (embedded)
 * wallet connects — while the connect modal is still open. AppKit then skips
 * its approval view (the modal is already open), and when the modal closes
 * with an empty transaction stack it aborts every open request: "Request was
 * aborted". Sending after the close lets AppKit open the approval view.
 */
export function waitForModalClose(): Promise<void> {
  const kit = appKit;
  if (!kit?.isOpen()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined = undefined as (() => void) | undefined;
    const done = () => {
      clearTimeout(timer);
      unsubscribe?.();
      resolve();
    };
    const timer = setTimeout(done, MODAL_CLOSE_WAIT_MS);
    unsubscribe = kit.subscribeState((state) => {
      if (!state.open) done();
    });
    if (!kit.isOpen()) done();
  });
}

async function signSolanaMessage(provider: SolanaProvider, message: string): Promise<string> {
  const signature = await routeSolanaToSessionChain(provider).signMessage(new TextEncoder().encode(message));
  return Buffer.from(signature).toString("base64");
}

function mapAppKitStatus(status: "connected" | "disconnected" | "connecting" | "reconnecting" | undefined): WalletStatus {
  return status === "connected" ? "connected" : status === "disconnected" || status === undefined ? "disconnected" : "connecting";
}

type EmbeddedAccount = { address: string; type: string };
const EMBEDDED_EVM_KEY = "agentguild.embeddedEvmLogin";

/**
 * The login address for an embedded (email/social) wallet's EVM account.
 * The wallet holds an EOA and a smart account, and AppKit reports whichever
 * the active network supports — the smart account on Ethereum, the EOA on
 * Tempo/Hyperliquid — so the login flipped between two wallets on network
 * switches. Always log in as the smart account: it's what existing accounts
 * are keyed to. The EOA → smart account pair is remembered (outside
 * clearWalletStorage's prefixes) for sessions that report only the EOA.
 */
export function pinEmbeddedEvmLogin(address: string, accounts: EmbeddedAccount[] | undefined): string {
  const smart = accounts?.find((a) => a.type === "smartAccount")?.address;
  const eoa = accounts?.find((a) => a.type === "eoa")?.address;
  try {
    if (smart) {
      if (eoa) localStorage.setItem(EMBEDDED_EVM_KEY, JSON.stringify({ eoa, smart }));
      return smart;
    }
    const pinned = JSON.parse(localStorage.getItem(EMBEDDED_EVM_KEY) ?? "null") as { eoa?: string; smart?: string } | null;
    if (pinned?.smart && pinned.eoa?.toLowerCase() === address.toLowerCase()) return pinned.smart;
  } catch {
    // localStorage unavailable or corrupt — fall back to the reported address.
  }
  return smart ?? address;
}

/** The parts of AppKit's embedded-wallet provider (W3mFrameProvider) used below. */
interface EmbeddedProvider {
  user?: { address?: string };
  connect?: (args: { chainId: number; preferredAccountType: string }) => Promise<{ address?: string }>;
}

/**
 * Make the embedded wallet sign as its smart account.
 *
 * It signs for the active network, so on Tempo/Hyperliquid it signs with the
 * EOA and the server rejects the login as "Invalid signature". Move to
 * Ethereum, where the smart account exists. AppKit reconnects there with the
 * account type it last stored, which may still be the EOA — then ask for the
 * smart account explicitly.
 */
async function activateSmartAccount(provider: unknown, smartAddress: string, switchNetwork: (n: AppKitNetwork) => Promise<void>) {
  const wallet = provider as EmbeddedProvider | undefined;
  const isSmart = (a?: string) => a?.toLowerCase() === smartAddress.toLowerCase();
  await switchNetwork(evmNetworks[0]);
  if (isSmart(wallet?.user?.address)) return;
  const user = await wallet?.connect?.({ chainId: Number(evmNetworks[0].id), preferredAccountType: "smartAccount" });
  if (!isSmart(user?.address)) {
    throw new Error("Your email/social wallet couldn't switch to its sign-in account. Disconnect and connect again.");
  }
}

// The login account is the active namespace's account, so it's always the
// account the wallet signs with. Embedded (email/social) wallets sign with the
// active chain's account only — asking them to sign as the other namespace's
// address fails with "Signer mismatch".
//
// The EVM address comes from AppKit, falling back to wagmi only while EVM is
// active: wagmi can restore a stale account from storage that no longer
// matches the live embedded-wallet session.
function useLoginAccount() {
  const { address: wagmiAddress, chainId: wagmiChainId, status: wagmiStatus } = useAccount();
  const evm = useAppKitAccount({ namespace: "eip155" });
  const solana = useAppKitAccount({ namespace: "solana" });
  const { walletProvider: solanaProvider } = useAppKitProvider<SolanaProvider>("solana");
  const { caipNetwork } = useAppKitNetwork();
  const active = caipNetwork?.chainNamespace;

  const evmAddress = evm.isConnected && evm.address
    ? evm.embeddedWalletInfo
      ? pinEmbeddedEvmLogin(evm.address, (evm.embeddedWalletInfo.user as { accounts?: EmbeddedAccount[] } | undefined)?.accounts)
      : evm.address
    : undefined;
  const solanaAddress = solana.isConnected ? solana.address : undefined;
  // The wallet is live on its EOA but logs in as its smart account, which
  // signs (and is verified) on Ethereum — see activateSmartAccount.
  const needsSmartAccount = Boolean(evmAddress && evmAddress.toLowerCase() !== evm.address?.toLowerCase());

  const evmState = (address: string) => ({
    namespace: "eip155" as const,
    address,
    needsSmartAccount,
    chainId: needsSmartAccount ? Number(evmNetworks[0].id) : wagmiChainId ?? (active === "eip155" ? Number(caipNetwork?.id) || null : null),
    status: (evm.isConnected ? mapAppKitStatus(evm.status) : wagmiStatus === "connected" ? "connected" : "connecting") as WalletStatus,
  });
  // The account can be reported before its provider is ready — report
  // "connecting" so auto-login doesn't try to sign with no provider.
  const solanaState = (address: string) =>
    solanaProvider
      ? { namespace: "solana" as const, address, chainId: 0, status: mapAppKitStatus(solana.status) }
      : { namespace: null, address: null, chainId: null, status: "connecting" as WalletStatus };
  const none = (status: WalletStatus) => ({ namespace: null, address: null, chainId: null, status });

  if (active === "eip155") {
    const address = evmAddress || wagmiAddress;
    if (address) return evmState(address);
    if (evm.status === "connecting" || evm.status === "reconnecting") return none("connecting");
  } else if (active === "solana") {
    if (solanaAddress) return solanaState(solanaAddress);
    if (solana.status === "connecting" || solana.status === "reconnecting") return none("connecting");
  }
  // Active namespace has no account (e.g. mid-switch, or a single-namespace
  // wallet) — use whichever namespace is connected.
  if (evmAddress) return evmState(evmAddress);
  if (solanaAddress) return solanaState(solanaAddress);
  return none("disconnected");
}

function useWallet(): WalletState {
  const { address, chainId, status } = useLoginAccount();
  return { address, chainId, status };
}

function useSignMessage() {
  const { signMessageAsync } = useWagmiSignMessage();
  const login = useLoginAccount();
  const { namespace, address } = login;
  const needsSmartAccount = "needsSmartAccount" in login && login.needsSmartAccount;
  const { switchNetwork } = useAppKitNetwork();
  const { walletProvider: evmProvider } = useAppKitProvider<EIP1193Provider>("eip155");
  const { walletProvider: solanaProvider } = useAppKitProvider<SolanaProvider>("solana");

  return async (message: string) => {
    await waitForModalClose();
    if (namespace === "eip155" && address) {
      if (needsSmartAccount) await activateSmartAccount(evmProvider, address, switchNetwork);
      // Sign through AppKit's provider as the login address so the request
      // matches the wallet's live signer.
      if (evmProvider) {
        return evmProvider.request({
          method: "personal_sign",
          params: [toHex(message), address as `0x${string}`],
        });
      }
      return signMessageAsync({ message, account: address as `0x${string}` });
    }
    if (namespace !== "solana" || !solanaProvider) throw new Error("No wallet connected");
    return signSolanaMessage(solanaProvider, message);
  };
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

// Email/social sign-in gives the user a Solana account alongside the EVM
// one; this exposes it for signing even when EVM is the login identity.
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

function useDisconnect() {
  // Only reachable when AppKit was created; unconfigured → nothing to disconnect.
  // eslint-disable-next-line react-hooks/rules-of-hooks -- projectId is fixed at build time, so the hook order never changes
  return projectId ? useConfiguredDisconnect() : () => {};
}

function useConfiguredDisconnect() {
  const { disconnect } = useAppKitDisconnect();
  return () => disconnect();
}

const shorten = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;

// Connected → our own account menu (addresses, copy, disconnect) instead of
// AppKit's account view, so users never land on its network picker.
// Disconnected → AppKit's connect modal.
function ConfiguredButton({ label = "Connect", className }: ConnectButtonProps) {
  const { open } = useAppKit();
  const { address, namespace } = useLoginAccount();
  if (!address) {
    return (
      <Button className={className} onClick={() => open()}>
        {label}
      </Button>
    );
  }
  return <AccountMenu address={address} namespace={namespace!} className={className} />;
}

function AccountMenu({ address, namespace, className }: { address: string; namespace: LoginNamespace; className?: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [switching, setSwitching] = useState<LoginNamespace | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { disconnect } = useAppKitDisconnect();
  const { switchNetwork } = useAppKitNetwork();
  const evm = useAppKitAccount({ namespace: "eip155" });
  const solana = useAppKitAccount({ namespace: "solana" });
  const evmAddress = namespace === "eip155"
    ? address
    : evm.isConnected && evm.address
      ? evm.embeddedWalletInfo
        ? pinEmbeddedEvmLogin(evm.address, (evm.embeddedWalletInfo.user as { accounts?: EmbeddedAccount[] } | undefined)?.accounts)
        : evm.address
      : undefined;
  const solanaAddress = namespace === "solana" ? address : solana.isConnected ? solana.address : undefined;
  // Embedded (email/social) wallets hold both accounts and connect the other
  // one on switch; other wallets can only switch to a namespace they're on.
  const embedded = Boolean(evm.embeddedWalletInfo || solana.embeddedWalletInfo);
  const canUse = (ns: LoginNamespace) => embedded || (ns === "eip155" ? Boolean(evmAddress) : Boolean(solanaAddress));

  // Switching the active namespace changes the login account; useAutoSiwe
  // logs out the old session and signs in with the new account.
  const switchTo = async (ns: LoginNamespace) => {
    if (ns === namespace || switching) return;
    writeLoginChainPref(ns);
    setSwitching(ns);
    try {
      await switchNetwork(networkFor(ns));
    } catch (err) {
      console.warn("[wallet] Could not switch login chain:", err);
    } finally {
      setSwitching(null);
    }
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
      setTimeout(() => setCopied((c) => (c === value ? null : c)), 1500);
    } catch {
      // Clipboard unavailable — nothing to do.
    }
  };

  const rows = [
    ...(evmAddress ? [{ label: "EVM", value: evmAddress }] : []),
    ...(solanaAddress ? [{ label: "Solana", value: solanaAddress }] : []),
  ];
  const chains: { ns: LoginNamespace; label: string }[] = [
    { ns: "eip155", label: "EVM" },
    { ns: "solana", label: "Solana" },
  ];

  return (
    <div className="relative" ref={menuRef}>
      <Button
        className={className}
        variant="outline"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={address}
        onClick={() => setMenuOpen((o) => !o)}
      >
        <span className="font-mono">{shorten(address)}</span>
      </Button>
      {menuOpen && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1 bg-card border border-border rounded-lg shadow-lg py-1 z-50 min-w-[220px]"
        >
          <div className="px-3 pt-2 pb-1 text-[10px] uppercase tracking-wide text-muted-foreground">Signed in with</div>
          <div className="mx-3 mb-2 grid grid-cols-2 gap-1 rounded-md bg-muted/40 p-1" role="group" aria-label="Login chain">
            {chains.map(({ ns, label }) => (
              <button
                key={ns}
                type="button"
                aria-pressed={namespace === ns}
                disabled={!canUse(ns) || switching !== null}
                onClick={() => switchTo(ns)}
                title={canUse(ns) ? `Sign in with your ${label} account` : `This wallet has no ${label} account`}
                className={`rounded px-2 py-1 text-xs transition-colors disabled:opacity-40 ${
                  namespace === ns ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {switching === ns ? "Switching…" : label}
              </button>
            ))}
          </div>
          <div className="my-1 border-t border-border" />
          {rows.map((row) => (
            <button
              key={row.value}
              role="menuitem"
              onClick={() => copy(row.value)}
              className="w-full flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-muted/50"
              title={`Copy ${row.value}`}
            >
              <span className="text-muted-foreground">
                {row.label}
                {row.value === address && " · active"}
              </span>
              <span className="font-mono">{copied === row.value ? "Copied" : shorten(row.value)}</span>
            </button>
          ))}
          <div className="my-1 border-t border-border" />
          <button
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              disconnect();
            }}
            className="w-full text-left px-3 py-2 text-xs text-red-400 hover:bg-muted/50"
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

function ConnectButton(props: ConnectButtonProps) {
  if (!projectId) {
    return (
      <Button className={props.className} disabled title="Set NEXT_PUBLIC_REOWN_PROJECT_ID to enable wallet connect">
        {props.label ?? "Connect"}
      </Button>
    );
  }
  return <ConfiguredButton {...props} />;
}

export const walletConnectAdapter: WalletAdapter = {
  id: "walletconnect",
  name: "WalletConnect (Reown)",
  Provider,
  useWallet,
  useSignMessage,
  useDisconnect,
  ConnectButton,
  useSolanaSender,
  useSolanaMessageSigner,
  useEvmSender,
  storagePrefixes: ["wagmi.", "@appkit", "@w3m", "wc@2", "WALLETCONNECT", "walletConnect", "walletName", "solana-wallet-adapter"],
};
