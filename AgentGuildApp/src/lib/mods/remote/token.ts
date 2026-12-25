/**
 * Tokens Swarm gives to remote mods, proving a request came from here.
 *
 * Ed25519 JWTs valid for a minute, checked against the public key at
 * /api/mods/jwks — so there's no shared secret to hand out or leak, and a
 * token for one mod is useless at another (aud). Never carries the caller's
 * own credentials. The key is derived from SESSION_SECRET, like agent tokens.
 */
import crypto from "node:crypto";
import { SignJWT } from "jose";
import type { RemotePermission } from "./manifest";

export const REMOTE_TOKEN_ISSUER = "agent-guild";
export const REMOTE_TOKEN_TYPE = "agent-guild-mod+jwt";
const CALL_TTL_SECONDS = 60;
const PANEL_TTL_SECONDS = 300;

export interface RemoteCaller {
  kind: "agent" | "user";
  /** Agent id, or wallet address for a person. */
  id: string;
  orgId: string;
}

function derive(label: string): Buffer {
  const raw = process.env.SESSION_SECRET;
  if (!raw || raw.length < 32) throw new Error("SESSION_SECRET must be set (min 32 chars) to call remote mods");
  return crypto.createHmac("sha256", raw).update(label).digest();
}

function signingKey(): crypto.KeyObject {
  // Fixed PKCS#8 header for an Ed25519 private key, followed by the 32-byte seed.
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), derive("agent-guild:remote-mod-signing:v1")]);
  return crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

function publicJwk() {
  const { kty, crv, x } = crypto.createPublicKey(signingKey()).export({ format: "jwk" });
  const kid = crypto.createHash("sha256").update(String(x)).digest("base64url").slice(0, 16);
  return { kty, crv, x, kid, alg: "EdDSA", use: "sig" };
}

export function remoteModJwks() {
  return { keys: [publicJwk()] };
}

/** Stable id for this subject at this mod; two mods can't match theirs up. */
export function pseudonym(modId: string, kind: "org" | "agent" | "user", id: string): string {
  const mac = crypto.createHmac("sha256", derive("agent-guild:remote-mod-pseudonym:v1")).update(JSON.stringify([modId, kind, id])).digest("base64url");
  return `${kind}_${mac.slice(0, 24)}`;
}

export const sha256Hex = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");

function identityClaims(modId: string, caller: RemoteCaller, granted: readonly RemotePermission[]) {
  return {
    org: pseudonym(modId, "org", caller.orgId),
    kind: caller.kind,
    ...(granted.includes("org:identity") ? { org_id: caller.orgId } : {}),
    ...(caller.kind === "agent" && granted.includes("agent:identity") ? { agent_id: caller.id } : {}),
    ...(caller.kind === "user" && granted.includes("user:wallet") ? { wallet: caller.id } : {}),
  };
}

function sign(modId: string, caller: RemoteCaller, claims: Record<string, unknown>, ttl: number): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", typ: REMOTE_TOKEN_TYPE, kid: publicJwk().kid })
    .setIssuer(REMOTE_TOKEN_ISSUER)
    .setAudience(modId)
    .setSubject(pseudonym(modId, caller.kind, caller.id))
    .setIssuedAt(now)
    .setExpirationTime(now + ttl)
    .setJti(crypto.randomUUID())
    .sign(signingKey());
}

/** Token for one proxied tool call, tied to its exact method, target and body. */
export function signCallToken(
  modId: string,
  caller: RemoteCaller,
  granted: readonly RemotePermission[],
  call: { tool: string; method: string; target: string; body: string },
): Promise<string> {
  return sign(modId, caller, {
    ...identityClaims(modId, caller, granted),
    use: "call", tool: call.tool, method: call.method, target: call.target, body_sha256: sha256Hex(call.body),
  }, CALL_TTL_SECONDS);
}

/** Token posted into a panel's iframe so the mod's own backend knows who is looking. */
export function signPanelToken(modId: string, caller: RemoteCaller, granted: readonly RemotePermission[], panelId: string): Promise<string> {
  return sign(modId, caller, { ...identityClaims(modId, caller, granted), use: "panel", panel: panelId }, PANEL_TTL_SECONDS);
}
