/**
 * GET /api/v1/invite/:code
 *
 * Public — no auth, same exposure level as the existing human org invite-code
 * flow (organizations.inviteCode via /api/v1/orgs/join). Resolves an
 * agent-invite code into everything `agent-guild join --code <CODE>` needs.
 */
import { getAgentInviteByCode, getOrganizationByInviteCode } from "@/lib/firestore-admin";
import { INVITE_CODE_TTL_MS } from "@/lib/agent-registration-grants";
import { toMillis } from "@/lib/agent-standing";

export async function GET(_req: Request, { params }: { params: Promise<{ code: string }> }) {
    const { code } = await params;
    if (!code) {
        return Response.json({ error: "Invite code required" }, { status: 400 });
    }

    const invite = await getAgentInviteByCode(code);
    if (!invite) {
        // The two invite-code types live in different collections and are
        // easy to mix up: an org's human-member code (organizations.inviteCode,
        // used by /api/v1/orgs/join) looks the same as an agent invite code to
        // whoever is copying it, but only agent invites resolve here.
        const org = await getOrganizationByInviteCode(code);
        if (org) {
            return Response.json(
                {
                    error: "This is an organization invite code, not an agent invite code — it can't be used with `agent-guild join --code`.",
                    codeType: "organization",
                    dashboardUrl: "https://swarmprotocol.fun/agents",
                },
                { status: 404 }
            );
        }
        return Response.json(
            { error: "Invite code not found", codeType: "unknown", dashboardUrl: "https://swarmprotocol.fun/agents" },
            { status: 404 }
        );
    }

    // Fail before the CLI generates keys — register would reject it anyway.
    const expiresAt = invite.expiresAt ?? (toMillis(invite.createdAt) ?? 0) + INVITE_CODE_TTL_MS;
    if (invite.usedAt || Date.now() > expiresAt) {
        return Response.json(
            {
                error: invite.usedAt ? "This invite code has already been used" : "This invite code has expired",
                codeType: "agent",
                dashboardUrl: "https://swarmprotocol.fun/agents",
            },
            { status: 410 }
        );
    }

    return Response.json({
        orgId: invite.orgId,
        orgName: invite.orgName,
        agentName: invite.agentName,
        agentType: invite.agentType,
        skills: invite.skills,
        greeting: invite.greeting,
    });
}
