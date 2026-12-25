/**
 * POST /api/auth/firebase-token
 * Mints a new Firebase custom token for the caller's existing session.
 *
 * The session cookie and the browser's Firebase Auth user are stored
 * separately, so the browser can lose the Firebase one (cleared site data,
 * failed sign-in) while the cookie is still valid. Every client Firestore
 * call is then denied. This restores it without making the user sign in again.
 * Returns: { firebaseToken }
 */
import { validateSession } from "@/lib/session";
import { adminAuth } from "@/lib/firebase-admin";
import { canonicalizeWalletAddress } from "@/lib/wallet-address";

export async function POST() {
  try {
    // Checks the Firestore record too, so a logged-out cookie can't mint.
    const session = await validateSession();
    if (!session) {
      return Response.json({ error: "Not authenticated" }, { status: 401 });
    }

    // Same uid and claims as /api/auth/verify.
    const firebaseToken = await adminAuth().createCustomToken(
      canonicalizeWalletAddress(session.sub),
      { role: session.role },
    );
    return Response.json({ firebaseToken }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[auth/firebase-token] Error:", err);
    return Response.json({ error: "Failed to create Firebase token" }, { status: 500 });
  }
}
