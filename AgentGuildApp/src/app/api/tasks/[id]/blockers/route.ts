/**
 * GET /api/tasks/[id]/blockers
 *
 * Get all tasks that are blocking this task.
 */

import { NextRequest } from "next/server";
import { requireOrgMember } from "@/lib/auth-guard";
import { adminDb } from "@/lib/firebase-admin";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    // Get the task
    const taskDoc = await adminDb().collection("kanbanTasks").doc(id).get();
    if (!taskDoc.exists) {
      return Response.json({ error: "Task not found" }, { status: 404 });
    }

    const taskData = taskDoc.data()!;
    const auth = await requireOrgMember(request, taskData.orgId);
    if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status || 403 });
    const blockedBy = taskData.blockedBy || [];

    if (blockedBy.length === 0) {
      return Response.json({
        ok: true,
        blockers: [],
        count: 0,
        isBlocked: false,
      });
    }

    // Fetch all blocker tasks
    const blockerDocs = await Promise.all(
      blockedBy.map((blockerId: string) => adminDb().collection("kanbanTasks").doc(blockerId).get())
    );

    const blockers = blockerDocs
      // blockedBy is client-written, so it can name another org's task.
      .filter((d) => d.exists && d.data()?.orgId === taskData.orgId)
      .map((d) => ({
        id: d.id,
        ...d.data(),
      }));

    return Response.json({
      ok: true,
      blockers,
      count: blockers.length,
      isBlocked: blockers.length > 0,
      blockReason: taskData.blockReason || null,
    });
  } catch (err) {
    console.error("Get blockers error:", err);
    return Response.json(
      { error: "Failed to get blockers" },
      { status: 500 }
    );
  }
}
