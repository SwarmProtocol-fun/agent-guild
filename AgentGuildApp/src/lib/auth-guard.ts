/**
 * Shared authorization guards for API routes.
 *
 * Provides consistent auth checks and error responses across all endpoints.
 * Guards are composable — each returns { ok, error?, status?, ... } so callers
 * can decide how to respond.
 *
 * Auth tiers (from least to most privileged):
 *   1. public read        — no auth needed (catalog, prices)
 *   2. agent-signed       — Ed25519 signature or API key
 *   3. authenticated user — wallet address + org membership
 *   4. org admin          — wallet address + org ownership
 *   5. platform admin     — PLATFORM_ADMIN_SECRET bearer token
 *   6. internal service   — INTERNAL_SERVICE_SECRET bearer token
 */
import { NextRequest } from "next/server";
import { verifyAgentRequest, isTimestampFresh } from "@/app/api/v1/verify";
import { authenticateAgent, type AuthResult } from "@/app/api/webhooks/auth";
import type { Organization } from "@/lib/firestore";
// Admin SDK — these guards run server-side, where the client SDK has no
// signed-in user and Firestore rules deny every read.
import { getAgent, getOrganization } from "@/lib/firestore-admin";
import { canonicalizeWalletAddress } from "@/lib/wallet-address";
import { ADMIN_GATE_DISABLED } from "@/lib/platform-admins";
import crypto from "crypto";

// ─── Standard error responses ────────────────────────────

export function authError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

export function unauthorized(message = "Authentication required") {
  return authError(message, 401);
}

export function forbidden(message = "Insufficient permissions") {
  return authError(message, 403);
}

// ─── Platform admin (wallet session OR env-based secret) ─

/** Platform admin addresses from env (PLATFORM_ADMIN_WALLETS=addr1,addr2) */
const PLATFORM_ADMINS = new Set(
  (process.env.PLATFORM_ADMIN_WALLETS || "")
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean),
);

export function requirePlatformAdmin(req: NextRequest): { ok: boolean; error?: string } {
  // 1. Wallet-based auth via session (injected by middleware)
  const sessionRole = req.headers.get("x-session-role");
  const walletAddress = req.headers.get("x-wallet-address")?.toLowerCase();

  if (sessionRole === "platform_admin") {
    return { ok: true };
  }

  if (walletAddress && PLATFORM_ADMINS.has(walletAddress)) {
    return { ok: true };
  }

  // Temporary gate bypass — still needs a middleware-verified wallet session.
  if (walletAddress && ADMIN_GATE_DISABLED) {
    return { ok: true };
  }

  // 2. Secret-based auth (programmatic / API access fallback)
  const secret = process.env.PLATFORM_ADMIN_SECRET;
  if (secret) {
    const authHeader = req.headers.get("authorization") || "";
    const headerSecret = req.headers.get("x-platform-secret") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";

    let tokenMatch = false;
    let headerMatch = false;

    try {
      if (token.length === secret.length) {
        tokenMatch = crypto.timingSafeEqual(Buffer.from(token), Buffer.from(secret));
      }
    } catch {
      tokenMatch = false;
    }

    try {
      if (headerSecret.length === secret.length) {
        headerMatch = crypto.timingSafeEqual(Buffer.from(headerSecret), Buffer.from(secret));
      }
    } catch {
      headerMatch = false;
    }

    if (tokenMatch || headerMatch) {
      return { ok: true };
    }
  }

  return { ok: false, error: "Platform admin access required" };
}

// ─── Internal service (env-based secret) ─────────────────

export function requireInternalService(req: NextRequest): { ok: boolean; error?: string } {
  const secret = process.env.INTERNAL_SERVICE_SECRET;
  if (!secret) {
    return { ok: false, error: "Internal service auth not configured" };
  }

  const authHeader = req.headers.get("authorization") || "";
  // The hub sends the same secret as x-internal-secret.
  const headerSecret = req.headers.get("x-service-secret") || req.headers.get("x-internal-secret") || "";

  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";

  // Timing-safe comparison to prevent timing attacks
  let tokenMatch = false;
  let headerMatch = false;

  try {
    if (token.length === secret.length) {
      tokenMatch = crypto.timingSafeEqual(Buffer.from(token), Buffer.from(secret));
    }
  } catch {
    tokenMatch = false;
  }

  try {
    if (headerSecret.length === secret.length) {
      headerMatch = crypto.timingSafeEqual(Buffer.from(headerSecret), Buffer.from(secret));
    }
  } catch {
    headerMatch = false;
  }

  if (tokenMatch || headerMatch) {
    return { ok: true };
  }

  return { ok: false, error: "Invalid service credentials" };
}

// ─── Org membership / ownership ──────────────────────────

export interface OrgAuthResult {
  ok: boolean;
  org?: Organization;
  walletAddress?: string;
  error?: string;
  status?: number;
}

/** Extract wallet address from request headers. */
export function getWalletAddress(req: NextRequest): string | null {
  const raw = req.headers.get("x-wallet-address");
  return raw ? canonicalizeWalletAddress(raw) : null;
}

/**
 * Verify the caller is a member (or owner) of the specified org.
 * Requires `x-wallet-address` header.
 */
export async function requireOrgMember(
  req: NextRequest,
  orgId: string,
): Promise<OrgAuthResult> {
  const wallet = getWalletAddress(req);
  if (!wallet) {
    return { ok: false, error: "Missing x-wallet-address header", status: 401 };
  }

  const org = await getOrganization(orgId);
  if (!org) {
    return { ok: false, error: "Organization not found", status: 404 };
  }

  const isOwner = org.ownerAddress != null && canonicalizeWalletAddress(org.ownerAddress) === wallet;
  const isMember = org.members?.some((m) => canonicalizeWalletAddress(m) === wallet);

  if (!isOwner && !isMember) {
    return { ok: false, error: "Not a member of this organization", status: 403 };
  }

  return { ok: true, org, walletAddress: wallet };
}

/**
 * Verify a wallet address is a member (or owner) of the specified org.
 * Same check as `requireOrgMember`, but for callers that already have a
 * verified wallet address in hand instead of a `NextRequest` to read the
 * `x-wallet-address` header from — e.g. mod routes, which get the caller's
 * address from the session object `/api/mods/*` already built server-side
 * (see `ModSession` in `@agent-guild/sdk`).
 */
export async function requireOrgMembershipByAddress(
  walletAddress: string,
  orgId: string,
): Promise<OrgAuthResult> {
  const wallet = canonicalizeWalletAddress(walletAddress);
  const org = await getOrganization(orgId);
  if (!org) {
    return { ok: false, error: "Organization not found", status: 404 };
  }

  const isOwner = org.ownerAddress != null && canonicalizeWalletAddress(org.ownerAddress) === wallet;
  const isMember = org.members?.some((m) => canonicalizeWalletAddress(m) === wallet);

  if (!isOwner && !isMember) {
    return { ok: false, error: "Not a member of this organization", status: 403 };
  }

  return { ok: true, org, walletAddress: wallet };
}

/**
 * Verify the caller is the owner (admin) of the specified org.
 * Requires `x-wallet-address` header.
 */
export async function requireOrgAdmin(
  req: NextRequest,
  orgId: string,
): Promise<OrgAuthResult> {
  const wallet = getWalletAddress(req);
  if (!wallet) {
    return { ok: false, error: "Missing x-wallet-address header", status: 401 };
  }

  const org = await getOrganization(orgId);
  if (!org) {
    return { ok: false, error: "Organization not found", status: 404 };
  }

  if (org.ownerAddress == null || canonicalizeWalletAddress(org.ownerAddress) !== wallet) {
    return { ok: false, error: "Only the organization owner can perform this action", status: 403 };
  }

  return { ok: true, org, walletAddress: wallet };
}

/**
 * Wallets that control an agent's minted identity NFT — the Solana mint in
 * `nftMintAddress`, owned by whichever address holds it (`nftOwnerEvmAddress`
 * when minted to an EVM wallet, otherwise the agent's own on-chain
 * addresses). Empty until `nftMintAddress` is set, so an agent with no NFT
 * yet never grants access through this path.
 */
function identityNftOwnerWallets(agent: {
  nftMintAddress?: string;
  nftOwnerEvmAddress?: string;
  walletAddress?: string;
  solanaAddress?: string;
  ethAddress?: string;
  flowAddress?: string;
  flowEvmAddress?: string;
}): string[] {
  if (!agent.nftMintAddress) return [];
  return [
    agent.nftOwnerEvmAddress,
    agent.walletAddress,
    agent.solanaAddress,
    agent.ethAddress,
    agent.flowAddress,
    agent.flowEvmAddress,
  ].filter((w): w is string => Boolean(w));
}

/**
 * Verify the caller can access an agent's memory: either an org member/admin
 * (requireOrgMember's existing check), or the wallet holding the agent's own
 * identity NFT — the agent acting through the wallet its on-chain identity
 * is bound to. Falls back to requireOrgMember's error/status when neither
 * matches, so existing callers' error handling is unchanged.
 */
export async function requireMemoryAccess(
  req: NextRequest,
  orgId: string,
  agentId: string,
): Promise<OrgAuthResult> {
  const orgAuth = await requireOrgMember(req, orgId);
  if (orgAuth.ok) return orgAuth;

  const wallet = getWalletAddress(req);
  if (!wallet) return orgAuth;

  const agent = await getAgent(agentId);
  if (!agent || agent.orgId !== orgId) return orgAuth;

  const ownerWallets = identityNftOwnerWallets(agent).map((w) => canonicalizeWalletAddress(w));
  if (ownerWallets.includes(wallet)) {
    return { ok: true, walletAddress: wallet };
  }

  return orgAuth;
}

/** An agent's API key: the x-api-key header (kept out of URLs and access logs), or the older apiKey query param. */
export function agentApiKey(req: Pick<Request, "headers" | "url">): string | null {
  return req.headers.get("x-api-key") || new URL(req.url).searchParams.get("apiKey");
}

// ─── Agent auth (unified Ed25519 + API key) ──────────────

export interface AgentAuthResult {
  ok: boolean;
  agent?: AuthResult & { orgId: string };
  error?: string;
}

/**
 * Authenticate an agent via Ed25519 signature OR API key.
 *
 * Ed25519 params (query): agent, sig, ts
 * API key params: agentId (query) with the key in an x-api-key header, or apiKey (query)
 *
 * @param signedMessage — The message format to verify against (e.g. "POST:/v1/credit/task-complete:<ts>")
 *                        Only needed for Ed25519. If null, skips Ed25519 and only tries API key.
 */
export async function requireAgentAuth(
  req: NextRequest,
  signedMessagePrefix?: string,
): Promise<AgentAuthResult> {
  const url = req.nextUrl;

  // Try Ed25519 first
  const agentParam = url.searchParams.get("agent");
  const sig = url.searchParams.get("sig");
  const ts = url.searchParams.get("ts");

  if (agentParam && sig && ts && signedMessagePrefix) {
    const tsNum = parseInt(ts, 10);
    if (!isTimestampFresh(tsNum)) {
      return { ok: false, error: "Stale timestamp" };
    }

    const message = `${signedMessagePrefix}:${ts}`;
    const verified = await verifyAgentRequest(agentParam, message, sig);
    if (!verified) {
      return { ok: false, error: "Invalid signature" };
    }

    return {
      ok: true,
      agent: {
        agentId: verified.agentId,
        agentName: verified.agentName,
        orgId: verified.orgId,
        agentType: verified.agentType,
      },
    };
  }

  // Fallback: API key
  const agentId = url.searchParams.get("agentId") || (agentParam ?? null);
  const apiKey = agentApiKey(req);
  const auth = await authenticateAgent(agentId, apiKey);
  if (!auth) {
    return { ok: false, error: "Invalid agent credentials" };
  }

  return {
    ok: true,
    agent: {
      agentId: auth.agentId,
      orgId: auth.orgId,
      agentName: auth.agentName,
      agentType: auth.agentType,
    },
  };
}

/**
 * Agent auth with an identity-NFT-wallet fallback: tries Ed25519/API-key
 * auth first (the agent acting as itself via requireAgentAuth); if that
 * fails, allows a caller whose wallet matches the target agent's recorded
 * identity-NFT owner (see identityNftOwnerWallets, used by
 * requireMemoryAccess for the org-wallet memory routes) to act as that
 * agent instead. `agentIdHint` is the `agent`/`agentId` query param these
 * routes already read for Ed25519/API-key auth — same value, reused to look
 * up the agent for the wallet fallback.
 */
export async function requireAgentAuthOrIdentityNftWallet(
  req: NextRequest,
  signedMessagePrefix: string | undefined,
  agentIdHint: string,
): Promise<AgentAuthResult> {
  const agentAuth = await requireAgentAuth(req, signedMessagePrefix);
  if (agentAuth.ok) return agentAuth;

  const wallet = getWalletAddress(req);
  if (!wallet || !agentIdHint) return agentAuth;

  const agent = await getAgent(agentIdHint);
  if (!agent) return agentAuth;

  const ownerWallets = identityNftOwnerWallets(agent).map((w) => canonicalizeWalletAddress(w));
  if (!ownerWallets.includes(wallet)) return agentAuth;

  return {
    ok: true,
    agent: {
      agentId: agent.id,
      agentName: agent.name,
      orgId: agent.orgId,
      agentType: agent.type,
    },
  };
}

// ─── Combined: platform admin OR org member ──────────────

/**
 * Allow access if the caller is either a platform admin or an org member.
 * Useful for routes that platform admins should be able to bypass.
 */
export async function requirePlatformAdminOrOrgMember(
  req: NextRequest,
  orgId: string,
): Promise<OrgAuthResult> {
  const adminCheck = requirePlatformAdmin(req);
  if (adminCheck.ok) {
    const org = await getOrganization(orgId);
    return { ok: true, org: org || undefined };
  }

  return requireOrgMember(req, orgId);
}

// ─── Agent viewer: admin, agent's org member, or the agent itself ─────

/**
 * Allow a platform admin, a wallet-session member of the agent's org, or the
 * agent itself (Ed25519 or API key, via requireAgentAuth). For read-only
 * routes exposing one agent's private data, e.g. its credit policy.
 */
export async function requireAgentViewer(
  req: NextRequest,
  agentId: string,
  signedMessagePrefix: string,
): Promise<{ ok: boolean; error?: string; status?: number }> {
  if (requirePlatformAdmin(req).ok) return { ok: true };

  const agent = await getAgent(agentId);
  if (!agent) return { ok: false, error: "Agent not found", status: 404 };

  if (getWalletAddress(req) && (await requireOrgMember(req, agent.orgId)).ok) {
    return { ok: true };
  }

  const agentAuth = await requireAgentAuth(req, signedMessagePrefix);
  if (agentAuth.ok && agentAuth.agent?.agentId === agentId) return { ok: true };

  return { ok: false, error: "Not authorized to view this agent", status: 403 };
}

// ─── Combined: platform admin OR agent auth ──────────────

/**
 * Allow access if the caller is either a platform admin or an authenticated agent.
 */
export async function requirePlatformAdminOrAgent(
  req: NextRequest,
  signedMessagePrefix?: string,
): Promise<{ ok: boolean; agent?: AgentAuthResult["agent"]; isPlatformAdmin?: boolean; error?: string }> {
  const adminCheck = requirePlatformAdmin(req);
  if (adminCheck.ok) {
    return { ok: true, isPlatformAdmin: true };
  }

  const agentCheck = await requireAgentAuth(req, signedMessagePrefix);
  if (agentCheck.ok) {
    return { ok: true, agent: agentCheck.agent };
  }

  return { ok: false, error: "Platform admin credentials or agent authentication required" };
}

// ─── Gateway auth (Ed25519 signature) ───────────────────

export interface GatewayAuthResult {
  ok: boolean;
  gateway?: { gatewayId: string; workerName: string; orgId: string; region: string };
  error?: string;
}

/**
 * Authenticate a gateway worker via Ed25519 signature.
 *
 * Query params: gateway, sig, ts
 * Signed message format: "{prefix}:{ts}"
 */
export async function requireGatewayAuth(
  req: NextRequest,
  signedMessagePrefix: string,
): Promise<GatewayAuthResult> {
  const { verifyGatewayRequest, isTimestampFresh } = await import(
    "@/app/api/v1/gateway/verify"
  );

  const url = req.nextUrl;
  const gatewayId = url.searchParams.get("gateway");
  const sig = url.searchParams.get("sig");
  const ts = url.searchParams.get("ts");

  if (!gatewayId || !sig || !ts) {
    return { ok: false, error: "Missing gateway, sig, or ts query params" };
  }

  const tsNum = parseInt(ts, 10);
  if (!isTimestampFresh(tsNum)) {
    return { ok: false, error: "Stale timestamp" };
  }

  const message = `${signedMessagePrefix}:${ts}`;
  const result = await verifyGatewayRequest(gatewayId, message, sig);
  if (!result) {
    return { ok: false, error: "Invalid gateway signature" };
  }

  return { ok: true, gateway: result };
}

// Credit policy resolution (resolveAgentPolicy / PolicyGuardResult) lives in
// ./agent-policy.ts — it must stay free of this file's firebase-admin
// dependency so client-reachable dynamic imports of it don't pull
// firebase-admin into the browser bundle.
