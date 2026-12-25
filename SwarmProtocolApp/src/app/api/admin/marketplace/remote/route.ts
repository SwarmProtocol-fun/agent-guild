/**
 * /api/admin/marketplace/remote — third-party mods across all orgs.
 *
 * GET                                    mods and the latest calls
 * POST { modId, action, reason? }        action: "disable" | "enable" (takes effect on the next call)
 */
import { NextRequest } from "next/server";
import { recordAuditEntry } from "@/lib/audit-log";
import { getWalletAddress, requirePlatformAdmin } from "@/lib/auth-guard";
import { listRemoteModsForAdmin, RemoteModError, setRemoteModStatus } from "@/lib/mods/remote/store";
import { isRemoteModId } from "@/lib/mods/remote/manifest";

export async function GET(req: NextRequest) {
  const auth = requirePlatformAdmin(req);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: 403 });
  return Response.json(await listRemoteModsForAdmin());
}

export async function POST(req: NextRequest) {
  const auth = requirePlatformAdmin(req);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { modId?: unknown; action?: unknown; reason?: unknown } | null;
  if (typeof body?.modId !== "string" || !isRemoteModId(body.modId) || body.modId.includes("/") || (body.action !== "disable" && body.action !== "enable")) {
    return Response.json({ error: "modId and action (disable or enable) are required" }, { status: 400 });
  }
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 500) : "";
  try {
    await setRemoteModStatus(body.modId, body.action === "disable" ? "disabled" : "active", reason);
  } catch (err) {
    if (err instanceof RemoteModError) return Response.json({ error: err.message }, { status: err.status });
    throw err;
  }
  await recordAuditEntry({
    action: `remote_mod.${body.action}`, performedBy: getWalletAddress(req) ?? "platform-admin",
    targetType: "mod_service", targetId: body.modId, metadata: { reason },
  }).catch(() => {});
  return Response.json({ ok: true });
}
