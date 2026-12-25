#!/usr/bin/env node
/**
 * Attach an email or phone number to an account from the wallet-login era, so
 * its owner can sign in and keep their orgs, agents and role.
 *
 * Whoever controls that email or phone gets full access to the account. Check
 * that the person asking really owns the wallet first.
 *
 * Dry run by default; pass --apply to write.
 *
 *   node --env-file=.env.local scripts/link-login.mjs <wallet address> <email | +phone>
 *   node --env-file=.env.local scripts/link-login.mjs <wallet address> <email | +phone> --apply
 *
 * Needs NEXT_PUBLIC_FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY.
 */
import { initializeApp, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

const apply = process.argv.includes("--apply");
const [wallet, contact] = process.argv.slice(2).filter((a) => a !== "--apply");
const isEvm = /^0x[0-9a-fA-F]{40}$/.test(wallet ?? "");
const isSolana = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet ?? "");
const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact ?? "");
const isPhone = /^\+[1-9]\d{6,14}$/.test(contact ?? "");
if (!(isEvm || isSolana) || !(isEmail || isPhone)) {
  console.error("Usage: link-login.mjs <wallet address> <email | +phone> [--apply]");
  process.exit(1);
}

const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
if (!projectId || !clientEmail || !privateKey) {
  console.error("Missing NEXT_PUBLIC_FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY");
  process.exit(1);
}

const app = initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
const auth = getAuth(app);
const uid = isEvm ? wallet.toLowerCase() : wallet; // same rule as canonicalizeWalletAddress
const orNull = (p) => p.catch((err) => { if (err.code === "auth/user-not-found") return null; throw err; });

const holder = await orNull(isEmail ? auth.getUserByEmail(contact) : auth.getUserByPhoneNumber(contact));
if (holder && holder.uid !== uid) {
  console.error(`${contact} already signs in to another account (${holder.uid}). Delete that Firebase user first if it's an empty one.`);
  process.exit(1);
}
const user = await orNull(auth.getUser(uid));
const orgs = await getFirestore(app).collection("organizations").where("members", "array-contains", uid).get();
console.log(`Account ${uid}: ${user ? "has a Firebase user" : "no Firebase user yet"}, member of ${orgs.size} org(s)`);
if (user?.email || user?.phoneNumber) console.log(`Already linked to: ${[user.email, user.phoneNumber].filter(Boolean).join(", ")}`);
if (!user && orgs.empty) {
  console.error("Nothing is stored under that wallet. Check the address.");
  process.exit(1);
}

if (!apply) {
  console.log(`Dry run: pass --apply to let ${contact} sign in to it.`);
} else {
  const login = isEmail ? { email: contact.toLowerCase(), emailVerified: true } : { phoneNumber: contact };
  if (user) await auth.updateUser(uid, login);
  else await auth.createUser({ uid, ...login });
  console.log(`Done. ${contact} now signs in to ${uid}.`);
}
