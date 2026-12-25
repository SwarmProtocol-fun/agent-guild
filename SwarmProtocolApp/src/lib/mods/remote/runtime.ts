/**
 * Remote mod dispatcher: /api/mods/x-<id>/<path…>.
 *
 * Only tools in the approved manifest are reachable. The caller's cookies,
 * signature, API key and bearer token stop here; the mod gets a one-minute
 * Swarm-signed token instead (./token.ts). Responses come back as JSON or
 * plain text whatever the mod claims, because they're served from our origin.
 */
import type { ModSession } from "@agent-guild/sdk";
import { requireOrgMembershipByAddress } from "@/lib/auth-guard";
import { getOrganizationsByWalletAdmin } from "@/lib/firestore-admin";
import { sendUpstream, type EgressResponse } from "@/lib/vault/egress";
import { matchRoute } from "../router";
import { RESERVED_PARAMS, type RemoteTool } from "./manifest";
import { getLiveRemoteMod, getRemoteInstall, grantedPermissions, installProblem, logRemoteCall } from "./store";
import { signCallToken, type RemoteCaller } from "./token";

const MAX_REQUEST_BYTES = 1_000_000;
const CALL_DEADLINE_MS = 25_000;

const fail = (status: number, error: string, code?: string) => Response.json({ error, ...(code ? { code } : {}) }, { status });

/** Work out which org a signed-in person is acting for. */
async function sessionCaller(session: ModSession, modId: string, orgId: string | null): Promise<RemoteCaller | Response> {
  if (orgId) {
    const member = await requireOrgMembershipByAddress(session.address, orgId);
    if (!member.ok) return fail(member.status ?? 403, member.error ?? "Not a member of this organization");
    return { kind: "user", id: session.address, orgId };
  }
  const orgs = await getOrganizationsByWalletAdmin(session.address);
  const installs = await Promise.all(orgs.map((o) => getRemoteInstall(o.id, modId)));
  const using = installs.filter((i) => i !== null);
  if (using.length === 1) return { kind: "user", id: session.address, orgId: using[0].orgId };
  if (!using.length) return fail(403, "This mod isn't installed for your organization.", "mod_not_installed");
  return fail(400, "Several of your organizations use this mod. Add ?orgId= to choose one.");
}

export async function handleRemoteModRequest(
  modId: string,
  req: Request,
  path: string[],
  session: ModSession | null,
  agent: { agentId: string; orgId: string } | null,
): Promise<Response> {
  if (!agent && !session) return fail(401, "Authentication required");
  const url = new URL(req.url);
  const caller = agent
    ? ({ kind: "agent", id: agent.agentId, orgId: agent.orgId } satisfies RemoteCaller)
    : await sessionCaller(session!, modId, url.searchParams.get("orgId"));
  if (caller instanceof Response) return caller;

  const mod = await getLiveRemoteMod(modId);
  if (!mod) return fail(404, "Mod not found");
  const install = await getRemoteInstall(caller.orgId, modId);
  const problem = installProblem(mod, install);
  if (problem) return fail(403, problem.error, problem.code);

  // Same shape bundled mods serve, so existing agents and the CLI need no changes.
  if (req.method === "GET" && path.join("/") === "agent/tools") {
    return Response.json({ mod: modId, basePath: `/api/mods/${modId}`, thirdParty: true, publisher: mod.publisher, tools: mod.manifest.tools });
  }

  const tool = findTool(mod.manifest.tools, req.method, path);
  if (!tool) return fail(404, "Not found");

  let body = "";
  if (req.method === "POST") {
    body = await req.text();
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) return fail(413, "Request body too large");
    try { JSON.parse(body || "{}"); } catch { return fail(400, "Body must be JSON"); }
    body ||= "{}";
  }

  for (const key of RESERVED_PARAMS) url.searchParams.delete(key);
  const target = new URL(mod.manifest.baseUrl);
  target.pathname = `${target.pathname.replace(/\/$/, "")}/${path.map((s) => encodeURIComponent(safeDecode(s))).join("/")}`;
  target.search = url.searchParams.toString();

  const started = Date.now();
  const finish = async (status: number, response: Response, error?: string) => {
    await logRemoteCall({ modId, orgId: caller.orgId, callerKind: caller.kind, callerId: caller.id, tool: tool.name, status, ms: Date.now() - started, error });
    return response;
  };

  let upstream: EgressResponse;
  try {
    const token = await signCallToken(modId, caller, grantedPermissions(mod, install!), {
      tool: tool.name, method: req.method, target: target.pathname + target.search, body,
    });
    upstream = await withDeadline(sendUpstream({
      url: target,
      method: req.method,
      headers: {
        "user-agent": "agent-guild-mods/1",
        accept: "application/json",
        authorization: `Bearer ${token}`,
        ...(req.method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(req.method === "POST" ? { body } : {}),
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return finish(502, fail(502, "The mod's server couldn't be reached", "mod_unreachable"), message);
  }

  if (upstream.truncated) return finish(502, fail(502, "The mod's response was too large", "mod_bad_response"), "response too large");
  if (upstream.status < 200 || (upstream.status >= 300 && upstream.status < 400)) {
    return finish(502, fail(502, "The mod's server tried to redirect", "mod_bad_response"), `status ${upstream.status}`);
  }
  const empty = upstream.status === 204 || upstream.status === 205;
  return finish(upstream.status, new Response(empty ? null : upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": isJson(upstream.body) ? "application/json" : "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  }));
}

function findTool(tools: RemoteTool[], method: string, path: string[]): RemoteTool | null {
  // Dot segments would be collapsed by URL parsing and escape the declared path.
  if (path.some((s) => [".", "..", ""].includes(safeDecode(s)))) return null;
  // Exact paths win over {param} ones, whatever order the manifest lists them in.
  const ordered = [...tools].sort((a, b) => Number(a.path.includes("{")) - Number(b.path.includes("{")));
  for (const tool of ordered) {
    const key = `${tool.method} ${tool.path.replace(/\{(\w+)\}/g, ":$1")}`;
    // matchRoute decodes params; undecodable input is simply not a match.
    try { if (matchRoute({ [key]: () => null }, method, path)) return tool; } catch { return null; }
  }
  return null;
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function isJson(s: string): boolean {
  try { JSON.parse(s); return true; } catch { return false; }
}

/** sendUpstream's timeout is per idle gap; this one bounds a slow drip too. */
function withDeadline<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Mod took too long to answer")), CALL_DEADLINE_MS); });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}
