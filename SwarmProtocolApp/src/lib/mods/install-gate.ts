/**
 * Bundled mods listed in the Market only work for orgs that installed them.
 * Mods an operator dropped into mods/ without a Market listing stay open to
 * every signed-in user, as does any route a mod declares public.
 */
import type { ModSession } from "@agent-guild/sdk";
import { getModInstallStatus, getOrganizationsByWalletAdmin } from "@/lib/firestore-admin";
import { MOD_REGISTRY } from "@/lib/skills";

// Only "yes" is remembered: installs take effect at once, removals within this window.
const CACHE_MS = 30_000;
const allowed = new Map<string, number>();

async function orgHasMod(orgId: string, registryId: string): Promise<boolean> {
  const status = await getModInstallStatus(orgId, registryId);
  return status.installed && status.enabled;
}

export async function callerHasMod(
  modId: string,
  session: ModSession | null,
  agent: { agentId: string; orgId: string } | null,
): Promise<boolean> {
  const entry = MOD_REGISTRY.find((m) => m.slug === modId);
  if (!entry) return true;
  const key = `${modId}|${agent ? `org:${agent.orgId}` : `user:${session?.address}`}`;
  if ((allowed.get(key) ?? 0) > Date.now()) return true;

  let ok = false;
  if (agent) ok = await orgHasMod(agent.orgId, entry.id);
  else if (session) {
    const orgs = await getOrganizationsByWalletAdmin(session.address);
    ok = (await Promise.all(orgs.map((o) => orgHasMod(o.id, entry.id)))).some(Boolean);
  }
  if (ok) {
    if (allowed.size > 5_000) allowed.clear();
    allowed.set(key, Date.now() + CACHE_MS);
  }
  return ok;
}
