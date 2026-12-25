/**
 * Remote mod records (Admin SDK only; firestore.rules deny browsers).
 *
 *   remoteMods/{modId}               the approved version of each mod
 *   remoteModInstalls/{org}__{mod}   an org's consent: host + permissions
 *   remoteModCalls                   one row per proxied call, kept 30 days
 *
 * A listing's own `status` still counts: suspending or deleting it in the
 * marketplace cuts the mod off on the next call.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { canonicalJson } from "@/lib/mod-integrity";
import { insecureEgressAllowed } from "@/lib/vault/egress";
import { isNewerVersion, parseRemoteManifest, type RemoteManifest, type RemotePermission } from "./manifest";
import { sha256Hex } from "./token";

const MODS = "remoteMods";
const INSTALLS = "remoteModInstalls";
const CALLS = "remoteModCalls";
const LISTINGS = "communityMarketItems";
const INVENTORY = "installedSkills";
const CALL_LOG_DAYS = 30;

export class RemoteModError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export interface RemoteMod {
  manifest: RemoteManifest;
  manifestHash: string;
  publisher: string;
  listingId: string;
  status: "active" | "disabled";
  disabledReason?: string;
}

export interface RemoteInstall {
  orgId: string;
  modId: string;
  enabled: boolean;
  origin: string;
  permissions: RemotePermission[];
}

/** Stored and hashed as one canonical string, so the hash covers every byte that runs. */
export function sealManifest(manifest: RemoteManifest): { json: string; hash: string } {
  const json = canonicalJson(manifest);
  return { json, hash: sha256Hex(json) };
}

function toMod(data: Record<string, unknown>): RemoteMod {
  return {
    manifest: JSON.parse(String(data.manifestJson)) as RemoteManifest,
    manifestHash: String(data.manifestHash),
    publisher: String(data.publisher),
    listingId: String(data.listingId),
    status: data.status === "active" ? "active" : "disabled",
    disabledReason: data.disabledReason ? String(data.disabledReason) : undefined,
  };
}

const installRef = (orgId: string, modId: string) => adminDb().collection(INSTALLS).doc(`${orgId}__${modId}`);
// Shows the mod in the org's inventory and sidebar. Browsers can write this
// collection, so it's display only: access is decided by remoteModInstalls.
const inventoryRef = (orgId: string, modId: string) => adminDb().collection(INVENTORY).doc(`remote_${orgId}__${modId}`);

/** A mod that may run right now: approved, not disabled, listing still up. */
export async function getLiveRemoteMod(modId: string): Promise<RemoteMod | null> {
  const snap = await adminDb().collection(MODS).doc(modId).get();
  if (!snap.exists) return null;
  const mod = toMod(snap.data()!);
  if (mod.status !== "active") return null;
  const listing = await adminDb().collection(LISTINGS).doc(mod.listingId).get();
  return listing.exists && listing.data()!.status === "approved" ? mod : null;
}

export async function getRemoteInstall(orgId: string, modId: string): Promise<RemoteInstall | null> {
  const snap = await installRef(orgId, modId).get();
  return snap.exists ? (snap.data() as RemoteInstall) : null;
}

/** Why this install can't be used with the current version of the mod, or null. */
export function installProblem(mod: RemoteMod, install: RemoteInstall | null): { code: string; error: string } | null {
  if (!install) return { code: "mod_not_installed", error: "This mod isn't installed for your organization. The owner can install it from the Market." };
  if (!install.enabled) return { code: "mod_disabled", error: "This mod is switched off for your organization." };
  if (install.origin !== new URL(mod.manifest.baseUrl).origin) {
    return { code: "mod_needs_consent", error: "This mod moved to a different server. The organization owner has to approve it again in the Market." };
  }
  return null;
}

/** What the org agreed to share, limited to what the current version still asks for. */
export function grantedPermissions(mod: RemoteMod, install: RemoteInstall): RemotePermission[] {
  return install.permissions.filter((p) => mod.manifest.permissions.includes(p));
}

/** Refuse a submission for an id someone else owns, or a version that isn't newer. */
export async function checkSubmission(manifest: RemoteManifest, publisher: string): Promise<void> {
  const snap = await adminDb().collection(MODS).doc(manifest.id).get();
  if (snap.exists) assertCanReplace(toMod(snap.data()!), manifest, publisher);
}

function assertCanReplace(current: RemoteMod, next: RemoteManifest, publisher: string): void {
  if (current.publisher !== publisher) throw new RemoteModError(`The id "${next.id}" belongs to another publisher`, 409);
  if (!isNewerVersion(next.version, current.manifest.version)) {
    throw new RemoteModError(`Version ${next.version} must be higher than the approved ${current.manifest.version}`, 409);
  }
}

/**
 * Make a reviewed listing the live version. `reviewedHash` is the hash the
 * admin was shown, so what goes live is exactly what was read.
 */
export async function approveRemoteListing(listingId: string, reviewedHash: unknown, approvedBy: string): Promise<void> {
  const db = adminDb();
  const listingRef = db.collection(LISTINGS).doc(listingId);
  await db.runTransaction(async (tx) => {
    const listing = (await tx.get(listingRef)).data();
    if (!listing?.remoteManifest) throw new RemoteModError("Listing has no remote manifest", 400);
    const parsed = parseRemoteManifest(JSON.parse(String(listing.remoteManifest)), { allowInsecure: insecureEgressAllowed() });
    if (!parsed.ok) throw new RemoteModError(`Manifest is no longer valid: ${parsed.errors.join("; ")}`, 400);
    const { json, hash } = sealManifest(parsed.manifest);
    if (reviewedHash !== hash) throw new RemoteModError("Approval must include the hash of the manifest that was reviewed. Reload and check it again.", 409);

    const modRef = db.collection(MODS).doc(parsed.manifest.id);
    const existing = await tx.get(modRef);
    const current = existing.exists ? toMod(existing.data()!) : null;
    const publisher = String(listing.submittedBy);
    // Re-approving the listing that's already live (after a suspension) is fine.
    if (current && current.listingId !== listingId) assertCanReplace(current, parsed.manifest, publisher);
    else if (current && current.publisher !== publisher) throw new RemoteModError("Publisher mismatch", 409);
    const previous = current && current.listingId !== listingId ? db.collection(LISTINGS).doc(current.listingId) : null;
    const previousExists = previous ? (await tx.get(previous)).exists : false;

    tx.set(modRef, {
      manifestJson: json, manifestHash: hash, publisher, listingId,
      // An admin's off switch survives new versions.
      status: current?.status ?? "active",
      ...(current?.disabledReason ? { disabledReason: current.disabledReason } : {}),
      approvedBy, approvedAt: FieldValue.serverTimestamp(),
    });
    if (previous && previousExists) tx.update(previous, { status: "superseded" });
  });
}

export async function setRemoteModStatus(modId: string, status: "active" | "disabled", reason: string): Promise<void> {
  const ref = adminDb().collection(MODS).doc(modId);
  if (!(await ref.get()).exists) throw new RemoteModError("Mod not found", 404);
  await ref.update({ status, disabledReason: status === "disabled" ? reason : "", statusChangedAt: FieldValue.serverTimestamp() });
}

export async function installRemoteMod(input: { orgId: string; modId: string; acceptedHash: unknown; installedBy: string }): Promise<void> {
  const mod = await getLiveRemoteMod(input.modId);
  if (!mod) throw new RemoteModError("Mod not found", 404);
  if (input.acceptedHash !== mod.manifestHash) throw new RemoteModError("This mod was updated while you were looking at it. Reload and review it again.", 409);
  const install: RemoteInstall = {
    orgId: input.orgId, modId: input.modId, enabled: true,
    origin: new URL(mod.manifest.baseUrl).origin,
    permissions: mod.manifest.permissions,
  };
  const batch = adminDb().batch();
  batch.set(installRef(input.orgId, input.modId), {
    ...install, acceptedHash: mod.manifestHash, installedBy: input.installedBy, installedAt: FieldValue.serverTimestamp(),
  });
  batch.set(inventoryRef(input.orgId, input.modId), {
    orgId: input.orgId, skillId: input.modId, enabled: true, config: {},
    installedBy: input.installedBy, installedAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();
}

export async function uninstallRemoteMod(orgId: string, modId: string): Promise<void> {
  const batch = adminDb().batch();
  batch.delete(installRef(orgId, modId));
  batch.delete(inventoryRef(orgId, modId));
  await batch.commit();
}

export async function setRemoteInstallEnabled(orgId: string, modId: string, enabled: boolean): Promise<void> {
  if (!(await getRemoteInstall(orgId, modId))) throw new RemoteModError("Mod is not installed", 404);
  const batch = adminDb().batch();
  batch.update(installRef(orgId, modId), { enabled });
  batch.set(inventoryRef(orgId, modId), { orgId, skillId: modId, enabled }, { merge: true });
  await batch.commit();
}

/** An org's installs with their live mod (null when it's been pulled). */
export async function listOrgInstalls(orgId: string): Promise<{ install: RemoteInstall; mod: RemoteMod | null }[]> {
  const snap = await adminDb().collection(INSTALLS).where("orgId", "==", orgId).get();
  return Promise.all(snap.docs.map(async (d) => {
    const install = d.data() as RemoteInstall;
    return { install, mod: await getLiveRemoteMod(install.modId) };
  }));
}

export interface RemoteCallLog {
  modId: string;
  orgId: string;
  callerKind: "agent" | "user";
  callerId: string;
  tool: string;
  status: number;
  ms: number;
  error?: string;
}

/** Never throws: a logging outage mustn't fail the call it describes. */
export async function logRemoteCall(entry: RemoteCallLog): Promise<void> {
  try {
    await adminDb().collection(CALLS).add({
      ...entry,
      error: entry.error ?? null,
      at: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + CALL_LOG_DAYS * 86_400_000),
    });
  } catch (err) {
    console.error(`[mod:${entry.modId}] couldn't log call:`, err);
  }
}

export async function listRemoteModsForAdmin() {
  const db = adminDb();
  const [mods, calls] = await Promise.all([
    db.collection(MODS).get(),
    db.collection(CALLS).orderBy("at", "desc").limit(200).get(),
  ]);
  return {
    mods: mods.docs.map((d) => {
      const { manifest, ...rest } = toMod(d.data());
      return { id: d.id, name: manifest.name, version: manifest.version, baseUrl: manifest.baseUrl, permissions: manifest.permissions, ...rest };
    }),
    calls: calls.docs.map((d) => {
      const c = d.data();
      return { id: d.id, modId: c.modId, orgId: c.orgId, callerKind: c.callerKind, callerId: c.callerId, tool: c.tool, status: c.status, ms: c.ms, error: c.error, at: c.at?.toMillis?.() ?? null };
    }),
  };
}
