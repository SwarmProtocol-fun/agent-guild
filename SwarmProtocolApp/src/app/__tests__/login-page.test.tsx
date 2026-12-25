/** /login: the email-link and SMS-code flows, with only the Firebase SDK and fetch mocked. */
import { StrictMode, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
  session: { authenticated: false, loading: false, refresh: vi.fn() },
  search: new URLSearchParams(),
  replace: vi.fn(),
  sendLink: vi.fn(),
  isLink: vi.fn(),
  signInLink: vi.fn(),
  signInPhone: vi.fn(),
  customToken: vi.fn(),
  signOut: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("firebase/auth", () => ({
  RecaptchaVerifier: class { clear() {} },
  isSignInWithEmailLink: m.isLink,
  sendSignInLinkToEmail: m.sendLink,
  signInWithCustomToken: m.customToken,
  signInWithEmailLink: m.signInLink,
  signInWithPhoneNumber: m.signInPhone,
  signOut: m.signOut,
}));
vi.mock("@/lib/firebase", () => ({ auth: {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: m.replace }), useSearchParams: () => m.search }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/contexts/SessionContext", () => ({ useSession: () => m.session }));

import LoginPage from "../login/page";
import { parseIdentifier } from "@/lib/auth/login";

const user = { getIdToken: async () => "id-token" };
const KEY = "swarmprotocol.pendingLoginEmail";
const fetchMock = vi.fn();
const enter = (label: RegExp, value: string, button: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: button }));
};
const authError = (code: string) => Object.assign(new Error("Firebase: raw"), { code });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  m.session = { authenticated: false, loading: false, refresh: vi.fn() };
  m.search = new URLSearchParams();
  m.isLink.mockReturnValue(false);
  m.sendLink.mockResolvedValue(undefined);
  m.signInLink.mockResolvedValue({ user });
  m.confirm.mockResolvedValue({ user });
  m.signInPhone.mockResolvedValue({ confirm: m.confirm });
  m.customToken.mockResolvedValue({});
  m.signOut.mockResolvedValue(undefined);
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ firebaseToken: "custom" }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const expectSession = () =>
  waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/verify", expect.objectContaining({ body: JSON.stringify({ idToken: "id-token" }) }));
    expect(m.customToken).toHaveBeenCalledWith({}, "custom");
    expect(m.session.refresh).toHaveBeenCalled();
  });

describe("parseIdentifier", () => {
  it("tells emails from phone numbers", () => {
    expect(parseIdentifier(" Me@Example.com ")).toEqual({ kind: "email", value: "me@example.com" });
    expect(parseIdentifier("+1 (415) 555-0123")).toEqual({ kind: "phone", value: "+14155550123" });
  });
  it.each([["", /Enter your/], ["me@", /doesn't look right/], ["4155550123", /country code/], ["bob", /email address or a phone/]])(
    "explains what's wrong with %j", (input, message) => expect(() => parseIdentifier(input)).toThrow(message));
});

describe("login page", () => {
  it("emails a link that returns to the page the visitor wanted", async () => {
    m.search = new URLSearchParams("redirect=/jobs");
    render(<LoginPage />);
    enter(/email or phone/i, "me@example.com", "Continue");
    expect(await screen.findByText("Check your email")).toBeInTheDocument();
    expect(m.sendLink).toHaveBeenCalledWith({}, "me@example.com", { url: `${window.location.origin}/login?redirect=%2Fjobs`, handleCodeInApp: true });
    expect(localStorage.getItem(KEY)).toBe("me@example.com");
  });

  it("finishes an emailed link exactly once, even under StrictMode", async () => {
    m.isLink.mockReturnValue(true);
    localStorage.setItem(KEY, "me@example.com");
    render(<StrictMode><LoginPage /></StrictMode>);
    await expectSession();
    expect(m.signInLink).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("asks for the email when the link is opened in another browser", async () => {
    m.isLink.mockReturnValue(true);
    render(<LoginPage />);
    enter(/address this sign-in link/i, "me@example.com", "Sign in");
    await expectSession();
    expect(m.signInLink).toHaveBeenCalledWith({}, "me@example.com", window.location.href);
  });

  it("explains an expired link and lets the user start over", async () => {
    m.isLink.mockReturnValue(true);
    localStorage.setItem(KEY, "me@example.com");
    m.signInLink.mockRejectedValue(authError("auth/invalid-action-code"));
    render(<LoginPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("expired or was already used");
    expect(screen.getByLabelText(/email or phone/i)).toBeInTheDocument();
  });

  it("signs in with a texted code, after a wrong one", async () => {
    m.confirm.mockRejectedValueOnce(authError("auth/invalid-verification-code"));
    render(<LoginPage />);
    enter(/email or phone/i, "+1 415 555 0123", "Continue");
    expect(await screen.findByText("Enter your code")).toBeInTheDocument();
    expect(m.signInPhone.mock.calls[0][1]).toBe("+14155550123");
    enter(/6-digit code/i, "000000", "Sign in");
    expect(await screen.findByRole("alert")).toHaveTextContent("That code isn't right");
    enter(/6-digit code/i, "123456", "Sign in");
    await expectSession();
  });

  it("drops the Firebase user when our server refuses the sign-in", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Too many login attempts. Please try again later." }) });
    render(<LoginPage />);
    enter(/email or phone/i, "+14155550123", "Continue");
    await screen.findByText("Enter your code");
    enter(/6-digit code/i, "123456", "Sign in");
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many login attempts");
    expect(m.signOut).toHaveBeenCalled();
    expect(m.session.refresh).not.toHaveBeenCalled();
  });

  it.each([["redirect=/lending", "/lending"], ["redirect=https://evil.com", "/dashboard"]])("sends a signed-in user with ?%s to %s", async (q, target) => {
    m.session.authenticated = true;
    m.search = new URLSearchParams(q);
    render(<LoginPage />);
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith(target));
  });
});
