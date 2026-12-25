/**
 * SessionContext — React context for server-backed session state.
 *
 * Provides the frontend with durable session info (address, role, authenticated status)
 * fetched from the httpOnly cookie via /api/auth/session.
 *
 * Auth flow: Wallet connect → SIWE sign → POST /api/auth/verify → session cookie.
 * The wallet connection is still used for signing transactions, but the *session*
 * is what determines auth state.
 */
"use client";

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { signInWithCustomToken, signOut as firebaseSignOut } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { clearWalletStorage } from "@/lib/wallet";
import { debug } from "@/lib/debug";

export type UserRole = "operator" | "org_admin" | "platform_admin";

export interface Session {
  authenticated: boolean;
  address: string | null;
  role: UserRole | null;
  sessionId: string | null;
}

interface SessionContextValue extends Session {
  /** Whether the initial session check is still loading */
  loading: boolean;
  /** Re-fetch session from server */
  refresh: () => Promise<void>;
  /** Destroy the current session */
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue>({
  authenticated: false,
  address: null,
  role: null,
  sessionId: null,
  loading: true,
  refresh: async () => {},
  logout: async () => {},
});

export function useSession() {
  return useContext(SessionContext);
}

/**
 * The session cookie can outlive the browser's Firebase Auth user. Without
 * that user every client Firestore call fails with "Missing or insufficient
 * permissions", so mint a new one from the session. Failure is not fatal:
 * server routes still work with the cookie alone.
 */
async function restoreFirebaseUser(): Promise<void> {
  try {
    await auth.authStateReady();
    if (auth.currentUser) return;
    const res = await fetch("/api/auth/firebase-token", {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.timeout(8_000), // the whole app waits on this
    });
    if (!res.ok) throw new Error(`Firebase token request failed: ${res.status}`);
    const { firebaseToken } = await res.json();
    await signInWithCustomToken(auth, firebaseToken);
  } catch (err) {
    debug.error("[Swarm Protocol:Session] Firebase restore failed:", err);
  }
}

/** Delays before re-trying a session check that failed (not a "signed out" answer). */
const SESSION_RETRY_DELAYS_MS = [500, 1_500];

/**
 * GET /api/auth/session, retrying network and server errors. Throws if the
 * session still can't be checked, so callers can tell that from signed out.
 */
async function loadSession(): Promise<Session> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch("/api/auth/session", { credentials: "include" });
      debug.log("[Swarm Protocol:Session] Session response:", res.status);
      if (!res.ok) throw new Error(`Session check failed: ${res.status}`);
      const data = await res.json();
      return {
        authenticated: data.authenticated ?? false,
        address: data.address ?? null,
        role: data.role ?? null,
        sessionId: data.sessionId ?? null,
      };
    } catch (err) {
      if (attempt >= SESSION_RETRY_DELAYS_MS.length) throw err;
      await new Promise((r) => setTimeout(r, SESSION_RETRY_DELAYS_MS[attempt]));
    }
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({
    authenticated: false,
    address: null,
    role: null,
    sessionId: null,
  });
  const [loading, setLoading] = useState(true);
  const fetchedRef = useRef(false);
  // Last check errored, so "not authenticated" is unknown rather than confirmed.
  const checkFailedRef = useRef(false);

  // Debug: log session state changes
  useEffect(() => {
    debug.log("[Swarm Protocol:Session] State updated:", session);
  }, [session]);

  const fetchSession = useCallback(async () => {
    debug.log("[Swarm Protocol:Session] Fetching session...");
    try {
      const newSession = await loadSession();
      checkFailedRef.current = false;
      // Before setSession: consumers start reading Firestore once authenticated.
      if (newSession.authenticated) await restoreFirebaseUser();
      debug.log("[Swarm Protocol:Session] Setting session state to:", newSession);
      setSession(newSession);
    } catch (err) {
      // Keep whatever session we had: an outage isn't a logout.
      checkFailedRef.current = true;
      debug.error("[Swarm Protocol:Session] Fetch error:", err);
    } finally {
      setLoading(false);
      debug.log("[Swarm Protocol:Session] Loading complete");
    }
  }, []);

  // Fetch session on mount
  useEffect(() => {
    if (!fetchedRef.current) {
      fetchedRef.current = true;
      fetchSession();
    }
  }, [fetchSession]);

  // If session check completes as NOT authenticated, clear any stale
  // wallet state from localStorage. This prevents the wallet adapter from
  // auto-reconnecting and re-triggering SIWE when the user cleared cookies
  // externally (not through our logout flow).
  const cleanedRef = useRef(false);
  useEffect(() => {
    if (loading || session.authenticated || cleanedRef.current || checkFailedRef.current) return;
    cleanedRef.current = true;
    const removed = clearWalletStorage();
    if (removed > 0) debug.log("[Swarm Protocol:Session] Not authenticated — cleared stale wallet state:", removed, "keys");
  }, [loading, session.authenticated]);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } finally {
      // Clear Firebase Auth session (client-side Firestore access) even if
      // the logout request failed — otherwise the old uid survives into the
      // next login.
      await firebaseSignOut(auth).catch(() => {});
      // Clear persisted wallet state so the wallet doesn't auto-reconnect
      // and re-trigger SIWE on next load.
      clearWalletStorage();

      setSession({
        authenticated: false,
        address: null,
        role: null,
        sessionId: null,
      });
    }
  }, []);

  return (
    <SessionContext.Provider
      value={{
        ...session,
        loading,
        refresh: fetchSession,
        logout,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}
