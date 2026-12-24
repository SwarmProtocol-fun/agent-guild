/**
 * POST /api/v1/report-skills
 *
 * Allow a connected agent to report (or update) its skills/plugins and bio at any time.
 * Supports both Ed25519 signature auth and API key auth.
 *
 * Body: { skills: [{ id, name, type, version? }], bio?: string }
 *
 * Ed25519 query params: agent, sig, ts
 * API key query params: agentId, apiKey
 */
import { agentApiKey } from "@/lib/auth-guard";
import { NextRequest } from "next/server";
import { verifyAgentRequestDetailed, isTimestampFresh, unauthorized, unauthorizedFor, configUnavailable, isAdminConfigError } from "../verify";
import { authenticateAgent, unauthorized as webhookUnauthorized } from "../../webhooks/auth";
import { adminDb } from "@/lib/firebase-admin";
import { noteAgentHeartbeat, noteAgentOffline } from "@/lib/heartbeat";

interface ReportedSkillPayload {
    id: string;
    name: string;
    type: "skill" | "plugin";
    version?: string;
}

function sanitizeSkills(raw: unknown): ReportedSkillPayload[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((s): s is Record<string, unknown> =>
            typeof s === "object" && s !== null && typeof s.id === "string" && typeof s.name === "string"
        )
        .map(s => ({
            id: String(s.id),
            name: String(s.name),
            type: s.type === "plugin" ? "plugin" as const : "skill" as const,
            ...(s.version ? { version: String(s.version) } : {}),
        }));
}

export async function POST(req: NextRequest) {
    const url = req.nextUrl;

    // Parse body
    let body: Record<string, unknown>;
    try {
        body = await req.json();
    } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const skills = sanitizeSkills(body.skills);
    const bio = typeof body.bio === "string" ? body.bio.slice(0, 500) : undefined;

    // Authenticate — try Ed25519 first
    const agent = url.searchParams.get("agent");
    const sig = url.searchParams.get("sig");
    const ts = url.searchParams.get("ts");

    let agentId: string | null = null;

    if (agent && sig && ts) {
        const tsNum = parseInt(ts, 10);
        if (!isTimestampFresh(tsNum)) {
            return unauthorized("Stale timestamp", "STALE_TIMESTAMP");
        }

        const message = `POST:/v1/report-skills:${ts}`;
        try {
            const result = await verifyAgentRequestDetailed(agent, message, sig);
            if (!result.ok) return unauthorizedFor(result.reason);
            agentId = result.agentId;
        } catch (err) {
            if (isAdminConfigError(err)) return configUnavailable();
            return unauthorized();
        }
    } else {
        // Fallback: API key auth
        const paramAgentId = url.searchParams.get("agentId");
        const apiKey = agentApiKey(req);
        const auth = await authenticateAgent(paramAgentId, apiKey);
        if (!auth) return webhookUnauthorized();
        agentId = auth.agentId;
    }

    try {
        const agentRef = adminDb().collection("agents").doc(agentId!);
        const existing = await agentRef.get();
        const existingData = existing.data();
        const orgId = existingData?.orgId as string | undefined;
        const checkingOut = body.presence === "offline";

        // The daemon resends identical skills on every 30s heartbeat — only
        // write when they actually changed.
        const skillsChanged =
            JSON.stringify(existingData?.reportedSkills ?? null) !== JSON.stringify(skills) ||
            (!!bio && existingData?.bio !== bio);
        if (skillsChanged) {
            await agentRef.set({
                reportedSkills: skills,
                ...(bio ? { bio } : {}),
            }, { merge: true });
        }

        // Skills + heartbeat in one place. noteAgentHeartbeat owns
        // status/lastSeen so a stale "online" flag cannot survive a
        // dead process, and a live ping clears an earlier checkout.
        let status: string;
        if (checkingOut) {
            await noteAgentOffline(agentId!);
            status = "offline";
        } else {
            status = await noteAgentHeartbeat(agentId!, orgId);
        }

        // The heartbeat is the one signed call the CLI's daemon and `status`
        // make on every tick — piggyback the agent's current on-chain state
        // on it so `agent-guild status` can show a live txHash/error without
        // a second round trip (registerOnChain runs non-blocking after
        // register returns, so its result isn't known at register time).
        // Read from the snapshot above; on-chain fields aren't touched here.

        return Response.json({
            ok: true,
            agentId,
            status,
            presenceProtocol: 1,
            reportedSkills: skills.length,
            asn: existingData?.asn ?? null,
            onChainRegistered: existingData?.onChainRegistered === true,
            onChainTxHash: existingData?.onChainTxHash ?? null,
            onChainError: existingData?.onChainError ?? null,
        });
    } catch (err) {
        console.error("v1/report-skills error:", err);
        return Response.json(
            { error: "Internal server error" },
            { status: 500 }
        );
    }
}
