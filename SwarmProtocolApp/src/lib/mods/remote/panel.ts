/** Shared checks for showing a remote mod's panel to a signed-in org member. */
import { requireOrgMembershipByAddress } from "@/lib/auth-guard";
import { validateSession } from "@/lib/session";
import type { RemotePanel } from "./manifest";
import { getLiveRemoteMod, getRemoteInstall, installProblem, type RemoteInstall, type RemoteMod } from "./store";
import type { RemoteCaller } from "./token";

export type PanelAccess =
  | { ok: true; mod: RemoteMod; install: RemoteInstall; panel: RemotePanel; caller: RemoteCaller }
  | { ok: false; status: number; error: string };

export async function authorizePanel(modId: string, panelId: string, orgId: string | null): Promise<PanelAccess> {
  const session = await validateSession().catch(() => null);
  if (!session) return { ok: false, status: 401, error: "Sign in to use this mod." };
  if (!orgId) return { ok: false, status: 400, error: "orgId is required" };
  const member = await requireOrgMembershipByAddress(session.sub, orgId);
  if (!member.ok) return { ok: false, status: member.status ?? 403, error: member.error ?? "Not a member of this organization" };
  const mod = await getLiveRemoteMod(modId);
  const panel = mod?.manifest.panels.find((p) => p.id === panelId);
  if (!mod || !panel) return { ok: false, status: 404, error: "This mod panel isn't available." };
  const install = await getRemoteInstall(orgId, modId);
  const problem = installProblem(mod, install);
  if (problem) return { ok: false, status: 403, error: problem.error };
  return { ok: true, mod, install: install!, panel, caller: { kind: "user", id: session.sub, orgId } };
}
