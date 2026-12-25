/**
 * Passwordless login (client side): one identifier, an email or a phone number.
 *
 *   email → Firebase emails a sign-in link that comes back to /login
 *   phone → Firebase texts a 6-digit code
 *
 * Both end in establishSession(), which trades the Firebase ID token for our
 * httpOnly session cookie at POST /api/auth/verify.
 */
import {
  RecaptchaVerifier,
  isSignInWithEmailLink,
  sendSignInLinkToEmail,
  signInWithCustomToken,
  signInWithEmailLink,
  signInWithPhoneNumber,
  signOut,
  type ConfirmationResult,
  type User,
} from "firebase/auth";
import { auth } from "@/lib/firebase";

export type LoginIdentifier = { kind: "email"; value: string } | { kind: "phone"; value: string };

/** Firebase needs the address again to complete a link; remembering it skips the prompt in the same browser. */
const PENDING_EMAIL_KEY = "swarmprotocol.pendingLoginEmail";

/** Reads what the user typed. Throws an Error with a message fit to show them. */
export function parseIdentifier(input: string): LoginIdentifier {
  const text = input.trim();
  if (!text) throw new Error("Enter your email or phone number.");
  if (text.includes("@")) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new Error("That email address doesn't look right.");
    return { kind: "email", value: text.toLowerCase() };
  }
  const digits = text.replace(/[\s().-]/g, "");
  if (/^\+[1-9]\d{6,14}$/.test(digits)) return { kind: "phone", value: digits };
  if (/^\d+$/.test(digits)) throw new Error("Start your phone number with + and the country code, like +1 415 555 0123.");
  throw new Error("Enter an email address or a phone number.");
}

export async function sendEmailLink(email: string, redirect: string): Promise<void> {
  const url = `${window.location.origin}/login?redirect=${encodeURIComponent(redirect)}`;
  await sendSignInLinkToEmail(auth, email, { url, handleCodeInApp: true });
  try { localStorage.setItem(PENDING_EMAIL_KEY, email); } catch { /* we'll ask for it instead */ }
}

export function isEmailLink(href: string): boolean {
  return isSignInWithEmailLink(auth, href);
}

export function pendingEmail(): string | null {
  try { return localStorage.getItem(PENDING_EMAIL_KEY); } catch { return null; }
}

export async function completeEmailLink(email: string, href: string): Promise<void> {
  const { user } = await signInWithEmailLink(auth, email, href);
  try { localStorage.removeItem(PENDING_EMAIL_KEY); } catch { /* nothing stored */ }
  await establishSession(user);
}

/** Texts a code. `container` hosts the invisible reCAPTCHA Firebase requires. */
export async function sendPhoneCode(phone: string, container: HTMLElement): Promise<ConfirmationResult> {
  // A verifier can't render twice into one element, so give each send its own.
  const slot = container.appendChild(document.createElement("div"));
  const verifier = new RecaptchaVerifier(auth, slot, { size: "invisible" });
  try {
    return await signInWithPhoneNumber(auth, phone, verifier);
  } finally {
    verifier.clear();
    slot.remove();
  }
}

export async function completePhoneCode(confirmation: ConfirmationResult, code: string): Promise<void> {
  const { user } = await confirmation.confirm(code);
  await establishSession(user);
}

async function establishSession(user: User): Promise<void> {
  try {
    const res = await fetch("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ idToken: await user.getIdToken() }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Sign-in failed. Please try again.");
    // Same uid, plus the role claim. If it fails the user is still signed in
    // to Firebase under that uid, so client reads keep working.
    if (body.firebaseToken) await signInWithCustomToken(auth, body.firebaseToken).catch(() => {});
  } catch (err) {
    // Don't leave a Firebase user behind with no session to match it.
    await signOut(auth).catch(() => {});
    throw err;
  }
}

const MESSAGES: Record<string, string> = {
  "auth/invalid-action-code": "This sign-in link has expired or was already used. Request a new one.",
  "auth/expired-action-code": "This sign-in link has expired. Request a new one.",
  "auth/invalid-email": "That email doesn't match this sign-in link.",
  "auth/invalid-phone-number": "That phone number doesn't look right.",
  "auth/invalid-verification-code": "That code isn't right. Check it and try again.",
  "auth/code-expired": "That code has expired. Request a new one.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
  "auth/quota-exceeded": "We can't send any more sign-in messages right now. Try again later.",
  "auth/operation-not-allowed": "This sign-in method isn't available for that address or number.",
  "auth/billing-not-enabled": "Phone sign-in isn't available yet. Use your email instead.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/network-request-failed": "Network error. Check your connection and try again.",
  "auth/captcha-check-failed": "The security check failed. Reload the page and try again.",
};

/** A message to show the user for anything thrown above. */
export function loginErrorMessage(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string") return MESSAGES[code] ?? "Sign-in failed. Please try again.";
  return err instanceof Error && err.message ? err.message : "Sign-in failed. Please try again.";
}
