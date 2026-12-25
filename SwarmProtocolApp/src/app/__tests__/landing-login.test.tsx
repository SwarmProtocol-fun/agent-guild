/** Landing page: sign-in links for visitors, redirect for signed-in users. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const m = vi.hoisted(() => ({
  session: { authenticated: false, loading: false },
  search: new URLSearchParams(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: m.replace, push: vi.fn() }),
  useSearchParams: () => m.search,
  usePathname: () => "/",
}));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("next/image", () => ({ default: (p: { alt: string }) => <img alt={p.alt} /> }));
vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "dark", setTheme: vi.fn() }) }));
vi.mock("@/contexts/SessionContext", () => ({ useSession: () => m.session }));
vi.mock("@/hooks/useFeatured", () => ({ useFeatured: () => ({ featured: null, loaded: false }) }));

import LandingPage from "../page";

beforeEach(() => {
  m.session = { authenticated: false, loading: false };
  m.search = new URLSearchParams();
  m.replace.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
});
afterEach(() => vi.unstubAllGlobals());

describe("landing page login", () => {
  it("links visitors to /login and never asks for a wallet", () => {
    const { container } = render(<LandingPage />);
    const links = screen.getAllByRole("link", { name: "Sign in" });
    expect(links.length).toBeGreaterThan(0);
    links.forEach((l) => expect(l).toHaveAttribute("href", "/login"));
    expect(container).not.toHaveTextContent(/connect a wallet/i);
    expect(m.replace).not.toHaveBeenCalled();
  });

  it("carries ?redirect= through to /login", () => {
    m.search = new URLSearchParams("redirect=/jobs?id=1");
    render(<LandingPage />);
    expect(screen.getAllByRole("link", { name: "Sign in" })[0]).toHaveAttribute("href", "/login?redirect=%2Fjobs%3Fid%3D1");
  });

  it.each([["", "/dashboard"], ["redirect=/lending", "/lending"], ["redirect=https://evil.com", "/dashboard"]])(
    "sends a signed-in user with ?%s to %s", async (search, target) => {
      m.session = { authenticated: true, loading: false };
      m.search = new URLSearchParams(search);
      render(<LandingPage />);
      await waitFor(() => expect(m.replace).toHaveBeenCalledWith(target));
    });

  it("does not redirect while the session is loading", () => {
    m.session = { authenticated: true, loading: true };
    render(<LandingPage />);
    expect(m.replace).not.toHaveBeenCalled();
  });
});
