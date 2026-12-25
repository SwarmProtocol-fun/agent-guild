/**
 * Wallet contract between core and the crypto-wallet mod.
 *
 * Wallets are optional and have nothing to do with login. The mod
 * (mods/crypto-wallet) runs a wallet adapter and publishes a WalletSnapshot;
 * core reads it through the hooks in ./index.tsx and never imports a wallet SDK.
 */
import type { Connection, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";

export type WalletStatus = "connected" | "connecting" | "disconnected";

export interface WalletState {
  /** Connected account address, or null. */
  address: string | null;
  /** EVM chain id of the connected wallet (0 for Solana), or null. */
  chainId: number | null;
  status: WalletStatus;
}

/** A connected Solana wallet that can sign and broadcast a transaction. */
export interface SolanaSender {
  /** Base58 address of the Solana account that will sign. */
  address: string;
  /** Signs and broadcasts `tx` (fee payer and blockhash may be left for the wallet); resolves to its signature. */
  sendTransaction(tx: Transaction, connection: Connection): Promise<string>;
}

/** A connected EVM wallet that can send native ETH. */
export interface EvmSender {
  /** 0x address of the EVM account that will sign. */
  address: string;
  /** Switches the wallet to `chainId` if needed, sends `valueWei` to `to`, and resolves to the tx hash once broadcast (not mined). */
  sendNativeTransfer(input: { to: string; valueWei: bigint; chainId: number }): Promise<string>;
  /**
   * Switches the wallet to `chain` (adding it first if the wallet doesn't know
   * it), sends a contract call, and resolves to the tx hash once broadcast.
   */
  sendContractCall(input: { to: string; data: `0x${string}`; chain: EvmChainParams }): Promise<string>;
}

/** What a wallet needs to switch to (or add) an EVM chain. */
export interface EvmChainParams {
  chainId: number;
  name: string;
  rpcUrl: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  explorerUrl?: string;
}

/** The connected Solana account, able to sign arbitrary messages (e.g. wallet-link proofs). */
export interface SolanaMessageSigner {
  /** Base58 address of the Solana account. */
  address: string;
  /** Signs `message` (UTF-8) and resolves to the base64 Ed25519 signature. */
  signMessage(message: string): Promise<string>;
}

/** Signs transactions for our Solana program (gig escrow, agent registration). */
export interface SolanaSigner {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions?<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

/** Everything a running wallet adapter exposes to the app. */
export interface WalletSnapshot extends WalletState {
  /** Opens the wallet picker. */
  connect(): void;
  disconnect(): Promise<void> | void;
  /** Whether this adapter can sign for our Solana program at all, connected or not. */
  supportsSolanaPrograms: boolean;
  solanaSigner: SolanaSigner | null;
  solanaSender: SolanaSender | null;
  solanaMessageSigner: SolanaMessageSigner | null;
  evmSender: EvmSender | null;
}

export interface WalletRuntimeProps {
  onChange(snapshot: WalletSnapshot): void;
}
