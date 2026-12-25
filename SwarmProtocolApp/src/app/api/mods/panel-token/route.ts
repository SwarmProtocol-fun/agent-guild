/** POST /api/mods/panel-token { modId, panelId, orgId } — short-lived identity token for a panel iframe. */
import { authorizePanel } from "@/lib/mods/remote/panel";
import { grantedPermissions } from "@/lib/mods/remote/store";
import { signPanelToken } from "@/lib/mods/remote/token";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { modId?: unknown; panelId?: unknown; orgId?: unknown } | null;
  if (typeof body?.modId !== "string" || typeof body.panelId !== "string" || typeof body.orgId !== "string") {
    return Response.json({ error: "modId, panelId and orgId are required" }, { status: 400 });
  }
  const access = await authorizePanel(body.modId, body.panelId, body.orgId);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  const token = await signPanelToken(body.modId, access.caller, grantedPermissions(access.mod, access.install), body.panelId);
  return Response.json({ token }, { headers: { "cache-control": "no-store" } });
}
