/** The wallet mod runs only for orgs that installed it, and can't disturb the page beside it. */
import { useEffect, useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WalletRuntimeProps, WalletSnapshot } from "@/lib/wallet/types";

const m = vi.hoisted(() => ({ org: { id: "org1" }, owned: vi.fn(), crash: false }));
vi.mock("@/contexts/OrgContext", () => ({ useOrg: () => ({ currentOrg: m.org }) }));
vi.mock("@/lib/skills", () => ({ getOwnedItems: m.owned }));
vi.mock("@/lib/mods/generated/client", () => ({
  clientMods: { "crypto-wallet": async () => ({ default: { wallet: Runtime } }) },
}));

function Runtime({ onChange }: WalletRuntimeProps) {
  useEffect(() => onChange({ address: "SoLaddr", chainId: 0, status: "connected" } as WalletSnapshot), [onChange]);
  if (m.crash) throw new Error("wallet boom");
  return null;
}

import { ConnectWalletButton, useWallet } from "@/lib/wallet";
import { WalletModHost } from "../wallet-mod-host";

function Page() {
  const { address } = useWallet();
  const [n, setN] = useState(0);
  return <><p>wallet:{address ?? "none"}</p><button onClick={() => setN(n + 1)}>count {n}</button><ConnectWalletButton /></>;
}
const show = () => render(<WalletModHost><Page /></WalletModHost>);
const install = (enabled: boolean) => m.owned.mockResolvedValue([{ skillId: "crypto-wallet", enabled }]);
const inventoryChanged = () => act(async () => { window.dispatchEvent(new Event("agent-guild-inventory-changed")); });

beforeEach(() => {
  m.crash = false;
  m.owned.mockReset().mockResolvedValue([]);
});

describe("WalletModHost", () => {
  it("reports no wallet and points to the Market without the mod", async () => {
    show();
    await waitFor(() => expect(m.owned).toHaveBeenCalledWith("org1"));
    expect(screen.getByText("wallet:none")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /crypto wallet mod/i })).toHaveAttribute("href", "/market/crypto-wallet");
  });

  it("ignores a disabled install", async () => {
    install(false);
    show();
    await inventoryChanged();
    expect(screen.getByText("wallet:none")).toBeInTheDocument();
  });

  it("picks up an install and a removal without remounting the page", async () => {
    show();
    await inventoryChanged();
    fireEvent.click(screen.getByText("count 0"));
    install(true);
    await inventoryChanged();
    expect(await screen.findByText("wallet:SoLaddr")).toBeInTheDocument();
    expect(screen.getByText("count 1")).toBeInTheDocument();
    m.owned.mockResolvedValue([]);
    await inventoryChanged();
    expect(await screen.findByText("wallet:none")).toBeInTheDocument();
    expect(screen.getByText("count 1")).toBeInTheDocument();
  });

  it("keeps the page up if the wallet crashes", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    m.crash = true;
    install(true);
    show();
    await waitFor(() => expect(err).toHaveBeenCalledWith("[wallet] Wallet mod crashed:", expect.any(Error)));
    expect(screen.getByText("wallet:none")).toBeInTheDocument();
    err.mockRestore();
  });
});
