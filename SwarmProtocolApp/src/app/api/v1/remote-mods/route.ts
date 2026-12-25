/**
 * /api/v1/remote-mods — an org's third-party mods.
 *
 * GET    ?orgId=            installed mods and their panels (members)
 * GET    ?orgId=&modId=     one mod: what it does, asks for, and install state (members)
 * POST   { orgId, modId, manifestHash }   install, accepting that exact version (owner)
 * PATCH  { orgId, modId, enabled }        switch on or off (owner)
 * DELETE { orgId, modId }                 uninstall (owner)
 */
import { NextRequest } from "next/server";
import { requireOrgAdmin, requireOrgMember } from "@/lib/auth-guard";
import { isRemoteModId } from "@/lib/mods/remote/manifest";
import {
  getLiveRemoteMod, getRemoteInstall, installProblem, installRemoteMod, listOrgInstalls,
  RemoteModError, setRemoteInstallEnabled, uninstallRemoteMod,
} from "@/lib/mods/remote/store";

function failure(err: unknown) {
  if (err instanceof RemoteModError) return Response.json({ error: err.message }, { status: err.status });
  console.error("[remote-mods]", err);
  return Response.json({ error: "Something went wrong" }, { status: 500 });
}

export async function GET(req: NextRequest) {
  const orgId = req.nextUrl.searchParams.get("orgId");
  const modId = req.nextUrl.searchParams.get("modId");
  if (!orgId) return Response.json({ error: "orgId is required" }, { status: 400 });
  const auth = await requireOrgMember(req, orgId);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status ?? 403 });

  try {
    if (modId) {
      const [mod, install] = await Promise.all([getLiveRemoteMod(modId), getRemoteInstall(orgId, modId)]);
      if (!mod) return Response.json({ error: "Mod not found" }, { status: 404 });
      const problem = installProblem(mod, install);
      return Response.json({
        manifest: mod.manifest, manifestHash: mod.manifestHash, publisher: mod.publisher,
        install: install && {
          enabled: install.enabled, permissions: install.permissions,
          needsConsent: problem?.code === "mod_needs_consent",
        },
      });
    }
    const installs = await listOrgInstalls(orgId);
    return Response.json({
      mods: installs.map(({ install, mod }) => ({
        id: install.modId, enabled: install.enabled, available: !!mod,
        name: mod?.manifest.name ?? install.modId, panels: mod?.manifest.panels ?? [],
      })),
    });
  } catch (err) {
    return failure(err);
  }
}

async function change(req: NextRequest, apply: (b: { orgId: string; modId: string; raw: Record<string, unknown>; wallet: string }) => Promise<void>) {
  const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (typeof raw?.orgId !== "string" || !raw.orgId || typeof raw.modId !== "string" || !isRemoteModId(raw.modId) || /\//.test(raw.orgId + raw.modId)) {
    return Response.json({ error: "orgId and a third-party modId are required" }, { status: 400 });
  }
  const auth = await requireOrgAdmin(req, raw.orgId);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status ?? 403 });
  try {
    await apply({ orgId: raw.orgId, modId: raw.modId, raw, wallet: auth.walletAddress! });
    return Response.json({ ok: true });
  } catch (err) {
    return failure(err);
  }
}

export const POST = (req: NextRequest) => change(req, ({ orgId, modId, raw, wallet }) =>
  installRemoteMod({ orgId, modId, acceptedHash: raw.manifestHash, installedBy: wallet }));

export const PATCH = (req: NextRequest) => change(req, async ({ orgId, modId, raw }) => {
  if (typeof raw.enabled !== "boolean") throw new RemoteModError("enabled must be true or false", 400);
  await setRemoteInstallEnabled(orgId, modId, raw.enabled);
});

export const DELETE = (req: NextRequest) => change(req, ({ orgId, modId }) => uninstallRemoteMod(orgId, modId));
