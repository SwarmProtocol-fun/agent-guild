/** Who may use compute data that is stored against a scope (workspace, computer, agent or user). */
import type { NextRequest } from "next/server";
import { getWalletAddress, requireOrgMember } from "@/lib/auth-guard";
import { getAgent } from "@/lib/firestore-admin";
import { canonicalizeWalletAddress } from "@/lib/wallet-address";
import { getComputer, getWorkspace } from "./firestore";
import type { MemoryScopeType } from "./types";

/** Null when allowed, otherwise the error response to return. */
export async function requireComputeScope(req: NextRequest, type: MemoryScopeType, id: string): Promise<Response | null> {
  const wallet = getWalletAddress(req);
  if (!wallet) return Response.json({ error: "Authentication required" }, { status: 401 });

  if (type === "user") {
    return canonicalizeWalletAddress(id) === wallet
      ? null
      : Response.json({ error: "Not your data" }, { status: 403 });
  }

  const lookup = { workspace: getWorkspace, computer: getComputer, agent: getAgent }[type];
  const owner = lookup ? await lookup(id) : null;
  if (!owner) return Response.json({ error: "Not found" }, { status: 404 });
  const auth = await requireOrgMember(req, owner.orgId);
  return auth.ok ? null : Response.json({ error: auth.error }, { status: auth.status || 403 });
}
