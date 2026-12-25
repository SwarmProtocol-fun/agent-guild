/** WalletConnect adapter: what it publishes for a given AppKit state. AppKit and wagmi are mocked. */
import bs58 from "bs58";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { WalletSnapshot } from "../types";

type Ns = "eip155" | "solana";
interface Account {
  isConnected: boolean;
  address?: string;
  status?: "connected" | "disconnected" | "connecting" | "reconnecting";
  embeddedWalletInfo?: object;
}

const w = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_REOWN_PROJECT_ID = "test-project";
  return {
    accounts: {} as Record<string, Account>,
    caipNetwork: undefined as undefined | { id: number | string; chainNamespace: string },
    providers: {} as Record<string, unknown>,
    switchNetwork: vi.fn(),
    open: vi.fn(),
    disconnect: vi.fn(),
    createAppKit: vi.fn(),
  };
});

const SOLANA_DEVNET = { id: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1", chainNamespace: "solana", name: "Solana Devnet" };
const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;

vi.mock("@reown/appkit/react", () => ({
  createAppKit: w.createAppKit,
  useAppKit: () => ({ open: w.open }),
  useAppKitAccount: ({ namespace }: { namespace: Ns }) => w.accounts[namespace] ?? { isConnected: false, status: "disconnected" },
  useAppKitNetwork: () => ({ caipNetwork: w.caipNetwork, switchNetwork: w.switchNetwork }),
  useAppKitProvider: (ns: Ns) => ({ walletProvider: w.providers[ns] }),
  useDisconnect: () => ({ disconnect: w.disconnect }),
}));
vi.mock("@reown/appkit/networks", () => ({ solanaDevnet: SOLANA_DEVNET }));
vi.mock("@reown/appkit-adapter-wagmi", () => ({ WagmiAdapter: class { wagmiConfig = {}; } }));
vi.mock("@reown/appkit-adapter-solana/react", () => ({ SolanaAdapter: class {} }));
vi.mock("wagmi", () => ({
  WagmiProvider: Pass,
}));
vi.mock("@solana/wallet-adapter-wallets", () => ({ PhantomWalletAdapter: class {}, SolflareWalletAdapter: class {} }));

const EVM = "0x1111111111111111111111111111111111111111";
const SOL = "So1anaAddre55So1anaAddre55So1anaAddre55xyz";

const solanaProvider = () => ({ signMessage: vi.fn(async () => new Uint8Array([1, 2, 3])), sendTransaction: vi.fn() });
const evmProvider = () => ({ request: vi.fn(async () => "0xsig") });

/** Mounts the adapter and returns the latest snapshot it published. */
async function snapshot(): Promise<WalletSnapshot> {
  const { default: Runtime } = await import("../../../../mods/crypto-wallet/adapters/walletconnect");
  const onChange = vi.fn();
  render(<Runtime onChange={onChange} />);
  return onChange.mock.lastCall![0];
}

/** Embedded (email/social) wallet: both accounts connected, `active` namespace selected. */
function embeddedBoth(active: Ns) {
  w.accounts.eip155 = { isConnected: true, address: EVM, status: "connected", embeddedWalletInfo: {} };
  w.accounts.solana = { isConnected: true, address: SOL, status: "connected", embeddedWalletInfo: {} };
  w.providers = { eip155: evmProvider(), solana: solanaProvider() };
  w.caipNetwork = active === "eip155" ? { id: 1, chainNamespace: "eip155" } : SOLANA_DEVNET;
}

beforeEach(() => {
  w.accounts = {};
  w.caipNetwork = undefined;
  w.providers = {};
  w.switchNetwork.mockReset().mockResolvedValue(undefined);
  w.open.mockReset();
  w.disconnect.mockReset();
});

describe("snapshot", () => {
  it("is disconnected with no accounts, and connect() opens the modal", async () => {
    const s = await snapshot();
    expect(s).toMatchObject({ address: null, chainId: null, status: "disconnected", solanaSender: null, solanaMessageSigner: null, evmSender: null });
    s.connect();
    expect(w.open).toHaveBeenCalled();
  });

  it("shows the active network's account and offers both senders", async () => {
    embeddedBoth("eip155");
    const s = await snapshot();
    expect(s).toMatchObject({ address: EVM, chainId: 1, status: "connected" });
    expect(s.solanaSender?.address).toBe(SOL);
    expect(s.evmSender?.address).toBe(EVM);
    await s.disconnect();
    expect(w.disconnect).toHaveBeenCalled();
  });

  it("shows the Solana account when Solana is active", async () => {
    embeddedBoth("solana");
    expect(await snapshot()).toMatchObject({ address: SOL, chainId: 0 });
  });

  it("shows a Solana-only wallet even while an EVM network is active", async () => {
    embeddedBoth("eip155");
    delete w.accounts.eip155;
    expect(await snapshot()).toMatchObject({ address: SOL, chainId: 0 });
  });
});

describe("Solana signing", () => {
  describe("WalletConnect Solana session without the active (Devnet) network", () => {
    const MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

    // Mirrors @reown/appkit-adapter-solana's SolanaWalletConnectProvider:
    // every method funnels through internalRequest, which resolves the chain
    // from the active AppKit network — undefined when the session lacks it,
    // so UniversalProvider falls back to eip155:1.
    function wcProvider(approved: { id: string }[]) {
      const request = vi.fn(async ({ method }: { method: string; params?: unknown }, chainId?: string) => {
        if (!chainId) throw new Error(`The method "${method}" does not exist / is not available.`);
        return method === "solana_signMessage"
          ? { signature: bs58.encode(new Uint8Array([9, 8, 7])) }
          : { signature: bs58.encode(new Uint8Array(64).fill(1)) };
      });
      const p = {
        provider: { request },
        session: { namespaces: { solana: { accounts: [`${MAINNET}:${SOL}`] } } },
        chains: approved,
        getActiveChain: () => SOLANA_DEVNET,
        internalRequest(method: string, params: unknown) {
          const chain = this.chains.find((c) => this.getActiveChain()?.id === c.id);
          return request({ method, params }, chain ? `solana:${chain.id}` : undefined);
        },
        async signMessage(message: Uint8Array) {
          const r = (await this.internalRequest("solana_signMessage", { message: bs58.encode(message), pubkey: SOL })) as { signature: string };
          return bs58.decode(r.signature);
        },
        async sendTransaction(tx: { serialize: () => Uint8Array }, connection: { sendRawTransaction: (b: Uint8Array) => Promise<string> }) {
          await this.internalRequest("solana_signTransaction", { transaction: "tx" });
          return connection.sendRawTransaction(tx.serialize());
        },
      };
      return { p, request };
    }

    it("signs a message on the session's mainnet chain", async () => {
      embeddedBoth("solana");
      const { p, request } = wcProvider([]);
      w.providers.solana = p;
      const { solanaMessageSigner } = await snapshot();
      await expect(solanaMessageSigner!.signMessage("hello")).resolves.toBe(Buffer.from([9, 8, 7]).toString("base64"));
      expect(request).toHaveBeenCalledWith(
        { method: "solana_signMessage", params: { message: bs58.encode(new TextEncoder().encode("hello")), pubkey: SOL } },
        MAINNET,
      );
    });

    it("signs transactions on the session chain and broadcasts via the app's connection", async () => {
      embeddedBoth("solana");
      const { p, request } = wcProvider([]);
      w.providers.solana = p;
      const sender = (await snapshot()).solanaSender!;
      const connection = { sendRawTransaction: vi.fn(async () => "sig123") };
      await expect(sender.sendTransaction({ serialize: () => new Uint8Array([1]) } as never, connection as never)).resolves.toBe("sig123");
      expect(request).toHaveBeenCalledWith({ method: "solana_signTransaction", params: { transaction: "tx" } }, MAINNET);
      expect(connection.sendRawTransaction).toHaveBeenCalled();
    });

    it("leaves routing alone when the session approved the active network", async () => {
      embeddedBoth("solana");
      const { p, request } = wcProvider([SOLANA_DEVNET]);
      w.providers.solana = p;
      const { solanaMessageSigner } = await snapshot();
      await solanaMessageSigner!.signMessage("hello");
      expect(request).toHaveBeenCalledWith(expect.anything(), `solana:${SOLANA_DEVNET.id}`);
    });
  });
});

describe("EVM sender — chain switching", () => {
  const TEMPO = { chainId: 42431, name: "Tempo Testnet (Moderato)", rpcUrl: "https://rpc.moderato.tempo.xyz", nativeCurrency: { name: "Tempo", symbol: "TEMPO", decimals: 18 } };
  const UNKNOWN = { ...TEMPO, chainId: 777777, name: "Nowhere Chain" };

  /** EVM provider on `chainId` that rejects wallet_switchEthereumChain like the embedded wallet's iframe. */
  function provider(chainId: number) {
    return {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_chainId") return `0x${chainId.toString(16)}`;
        if (method === "wallet_switchEthereumChain") throw new Error("Requested RPC call is not allowed");
        if (method === "eth_sendTransaction") return "0xtx";
        return null;
      }),
    };
  }

  it("embedded wallet switches to Tempo through AppKit, never the raw RPC", async () => {
    embeddedBoth("eip155");
    const p = provider(1);
    w.providers.eip155 = p;
    const { evmSender } = await snapshot();
    await expect(evmSender!.sendContractCall({ to: EVM, data: "0xabcd", chain: TEMPO })).resolves.toBe("0xtx");
    expect(w.switchNetwork).toHaveBeenCalledTimes(1);
    expect(w.switchNetwork.mock.calls[0][0]).toMatchObject({ id: 42431 });
    expect(p.request.mock.calls.map(([r]) => r.method)).not.toContain("wallet_switchEthereumChain");
  });

  it("embedded wallet switches to Sepolia through AppKit for native transfers", async () => {
    embeddedBoth("eip155");
    w.providers.eip155 = provider(1);
    const { evmSender } = await snapshot();
    await evmSender!.sendNativeTransfer({ to: EVM, valueWei: 1n, chainId: 11155111 });
    expect(w.switchNetwork.mock.calls[0][0]).toMatchObject({ id: 11155111 });
  });

  it("embedded wallet gets a clear error for a chain AppKit doesn't know", async () => {
    embeddedBoth("eip155");
    w.providers.eip155 = provider(1);
    const { evmSender } = await snapshot();
    await expect(evmSender!.sendContractCall({ to: EVM, data: "0x", chain: UNKNOWN })).rejects.toThrow(/can't switch to Nowhere Chain/);
    expect(w.switchNetwork).not.toHaveBeenCalled();
  });

  it("skips switching when already on the chain", async () => {
    embeddedBoth("eip155");
    w.providers.eip155 = provider(42431);
    const { evmSender } = await snapshot();
    await evmSender!.sendContractCall({ to: EVM, data: "0x", chain: TEMPO });
    expect(w.switchNetwork).not.toHaveBeenCalled();
  });

  it("external wallets still switch via wallet_switchEthereumChain", async () => {
    w.accounts.eip155 = { isConnected: true, address: EVM, status: "connected" };
    const p = { request: vi.fn(async ({ method }: { method: string }) => (method === "eth_chainId" ? "0x1" : "0xtx")) };
    w.providers.eip155 = p;
    const { evmSender } = await snapshot();
    await evmSender!.sendContractCall({ to: EVM, data: "0x", chain: TEMPO });
    expect(p.request).toHaveBeenCalledWith({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xa5bf" }] });
    expect(w.switchNetwork).not.toHaveBeenCalled();
  });
});
