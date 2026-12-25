/**
 * A valid session cookie with no Firebase Auth user used to strand the user on
 * "Missing or insufficient permissions". The provider restores it on load.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
  auth: { currentUser: null as { uid: string } | null, authStateReady: async () => {} },
  signIn: vi.fn(),
}));
vi.mock("firebase/auth", () => ({ signInWithCustomToken: m.signIn, signOut: vi.fn(async () => {}) }));
vi.mock("@/lib/firebase", () => ({ auth: m.auth }));
vi.mock("@/lib/wallet", () => ({ clearWalletStorage: vi.fn(() => 0) }));

import { clearWalletStorage } from "@/lib/wallet";
import { SessionProvider, useSession } from "../SessionContext";

const ADDR = "0x1111111111111111111111111111111111111111";
const fetchMock = vi.fn();
let authenticated = true;
let tokenOk = true;
let sessionFailures = 0; // session checks that 503 before one succeeds

function Probe() {
  const s = useSession();
  return <><p>{s.loading ? "loading" : s.authenticated ? "in" : "out"}</p><button onClick={() => s.refresh()}>refresh</button><button onClick={() => s.logout()}>logout</button></>;
}
const show = () => render(<SessionProvider><Probe /></SessionProvider>);
const tokenCalls = () => fetchMock.mock.calls.filter(([u]) => u === "/api/auth/firebase-token").length;

beforeEach(() => {
  authenticated = true;
  tokenOk = true;
  sessionFailures = 0;
  vi.mocked(clearWalletStorage).mockClear();
  m.auth.currentUser = null;
  m.signIn.mockReset().mockResolvedValue({});
  fetchMock.mockReset().mockImplementation(async (url: string) =>
    url === "/api/auth/session"
      ? sessionFailures-- > 0 ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => (authenticated ? { authenticated, address: ADDR, role: "operator", sessionId: "s" } : { authenticated }) }
      : { ok: tokenOk, status: tokenOk ? 200 : 500, json: async () => ({ firebaseToken: "fb-token" }) },
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("SessionProvider Firebase restore", () => {
  it("signs in to Firebase before reporting the session as authenticated", async () => {
    let finish!: () => void;
    m.signIn.mockReturnValue(new Promise<void>((r) => (finish = r)));
    show();
    await waitFor(() => expect(m.signIn).toHaveBeenCalledWith(m.auth, "fb-token"));
    expect(screen.getByText("loading")).toBeInTheDocument();
    finish();
    expect(await screen.findByText("in")).toBeInTheDocument();
  });

  it("doesn't mint a token when Firebase is already signed in", async () => {
    m.auth.currentUser = { uid: ADDR };
    show();
    expect(await screen.findByText("in")).toBeInTheDocument();
    expect(tokenCalls()).toBe(0);
  });

  it("replaces a Firebase user left over from another account", async () => {
    m.auth.currentUser = { uid: "someone-else" };
    show();
    expect(await screen.findByText("in")).toBeInTheDocument();
    expect(m.signIn).toHaveBeenCalledWith(m.auth, "fb-token");
  });

  it("doesn't mint a token when logged out", async () => {
    authenticated = false;
    show();
    expect(await screen.findByText("out")).toBeInTheDocument();
    expect(tokenCalls()).toBe(0);
  });

  it("keeps the session if the restore fails, without retrying in a loop", async () => {
    tokenOk = false;
    show();
    expect(await screen.findByText("in")).toBeInTheDocument();
    expect(m.signIn).not.toHaveBeenCalled();
    expect(tokenCalls()).toBe(1);
  });
});

describe("SessionProvider when the session check errors", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const settle = () => act(() => vi.advanceTimersByTimeAsync(5_000));

  it("retries a brief failure", async () => {
    sessionFailures = 1;
    show();
    await settle();
    expect(screen.getByText("in")).toBeInTheDocument();
    expect(clearWalletStorage).not.toHaveBeenCalled();
  });

  it("stops loading if the check never succeeds", async () => {
    sessionFailures = Infinity;
    show();
    await settle();
    expect(screen.getByText("out")).toBeInTheDocument();
    expect(clearWalletStorage).not.toHaveBeenCalled();
  });

  it("keeps an existing session when a later refresh fails", async () => {
    show();
    await settle();
    sessionFailures = Infinity;
    fireEvent.click(screen.getByText("refresh"));
    await settle();
    expect(screen.getByText("in")).toBeInTheDocument();
  });

  it("forgets the wallet on logout, not merely on being signed out", async () => {
    authenticated = false;
    show();
    await settle();
    expect(clearWalletStorage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("logout"));
    await settle();
    expect(clearWalletStorage).toHaveBeenCalledTimes(1);
  });
});
