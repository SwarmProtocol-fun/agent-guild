# Wallets

Wallets are optional. They come from the **Crypto Wallet** mod (`SwarmProtocolApp/mods/crypto-wallet`), which an org installs from the Market, and are used for on-chain escrow, lending and identity NFTs. They play no part in [login](login.md).

## How it fits together

`components/wallet-mod-host.tsx` runs the mod beside the dashboard when the current org has it installed. The mod's adapter publishes a `WalletSnapshot` (`src/lib/wallet/types.ts`), and app code reads it from `@/lib/wallet`:

- `useWallet()` → `{ address, chainId, status }`
- `useSolanaSender()`, `useEvmSender()`, `useSolanaMessageSigner()` → a signer, or `null`
- `useSolanaProgramWallet()` → signing for our Solana program (gig escrow)
- `<ConnectWalletButton />` → opens the picker, or links to the mod if it isn't installed

Core never imports a wallet SDK. To find out who is signed in, use `useSessionAccount()` from `@/hooks/useAuthAddress`, not a wallet hook.

## Adapters

`NEXT_PUBLIC_WALLET_PROVIDER` picks one:

| Value | Wallets | Needs |
|---|---|---|
| `solana` (default) | Phantom, Solflare | Nothing |
| `walletconnect` | EVM and Solana wallets through Reown AppKit | `NEXT_PUBLIC_REOWN_PROJECT_ID`, with your domain on its allowlist |

To add one, write a component in `mods/crypto-wallet/adapters` that takes `{ onChange }` and calls it with a snapshot whenever its wallet state changes, then select it in `mods/crypto-wallet/client.tsx`.

The Tangem mod only works over WalletConnect and is hidden for now (`src/lib/hidden-features.ts`).
