/**
 * Wallet address canonicalization — chain-aware.
 *
 * EVM addresses are case-insensitive (checksummed hex), so they're safe to
 * lowercase for storage/comparison keys. Solana addresses are case-sensitive
 * base58 — lowercasing one silently produces a *different* address, not the
 * same one in a different format. Every place that keys/compares a wallet
 * address for identity (sessions, org ownership, admin lists, profiles,
 * analytics) must go through this instead of a bare `.toLowerCase()`.
 * Accounts created by email or phone have a Firebase uid there instead, which
 * is case-sensitive too and passes through unchanged.
 */
import { isAddress, getAddress } from "viem";

export function canonicalizeWalletAddress(address: string): string {
  return isAddress(address, { strict: false }) ? getAddress(address).toLowerCase() : address;
}

/** Whether this looks like a Solana address. Account ids from email/phone sign-in (28-char Firebase uids) don't. */
export function isSolanaAddress(address: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
}
