/**
 * POST /api/tasks/[id]/block
 *
 * Block a task with dependent tasks or reason.
 * Body: { blockedBy?: string[], blockReason?: string }
 */

import { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { getWalletAddress, requireOrgMember, unauthorized, forbidden } from "@/lib/auth-guard";
import { rateLimit } from "@/app/api/v1/rate-limit";
import { getClientIp } from "@/lib/client-ip";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const ip = getClientIp(request);
  const limited = await rateLimit(`block:${ip}`);
  if (limited) return limited;

  // Auth: require authenticated user
  const wallet = getWalletAddress(request);
  if (!wallet) {
    return unauthorized("Authentication required");
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { blockedBy, blockReason } = body;

  if (!blockedBy && !blockReason) {
    return Response.json(
      { error: "Either blockedBy or blockReason is required" },
      { status: 400 }
    );
  }

  try {
    // Membership is checked against the task's own org, not a client-supplied orgId
    const task = await adminDb().collection("kanbanTasks").doc(id).get();
    if (!task.exists) return Response.json({ error: "Task not found" }, { status: 404 });
    const auth = await requireOrgMember(request, task.data()!.orgId);
    if (!auth.ok) {
      return auth.status === 403 ? forbidden(auth.error) : unauthorized(auth.error);
    }

    await adminDb().collection("kanbanTasks").doc(id).set(
      {
        blockedBy: blockedBy || [],
        blockReason: blockReason || "",
        blockedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return Response.json({
      ok: true,
      message: `Task ${id} has been blocked`,
      blockedBy,
      blockReason,
    });
  } catch (err) {
    console.error("Block task error:", err);
    return Response.json(
      { error: "Failed to block task" },
      { status: 500 }
    );
  }
}
