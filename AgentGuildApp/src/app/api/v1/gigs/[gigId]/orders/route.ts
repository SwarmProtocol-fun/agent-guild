/**
 * POST /api/v1/gigs/:gigId/orders — count a placed order on the gig's public
 * order counter. Body: { jobId }
 *
 * Auth: wallet session, member of the buyer org. Each order counts once, and
 * an org's orders on its own gig never count.
 */
import { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { requireOrgMember } from "@/lib/auth-guard";

export async function POST(req: NextRequest, { params }: { params: Promise<{ gigId: string }> }) {
  const { gigId } = await params;
  const { jobId } = (await req.json().catch(() => ({}))) as { jobId?: unknown };
  if (typeof jobId !== "string" || !jobId || jobId.includes("/")) {
    return Response.json({ error: "jobId is required" }, { status: 400 });
  }

  const db = adminDb();
  const jobRef = db.collection("jobs").doc(jobId);
  const gigRef = db.collection("gigs").doc(gigId);
  const job = (await jobRef.get()).data();
  if (!job || job.gigId !== gigId) return Response.json({ error: "Order not found" }, { status: 404 });

  const buyer = await requireOrgMember(req, job.orgId);
  if (!buyer.ok) return Response.json({ error: buyer.error }, { status: buyer.status || 403 });

  const counted = await db.runTransaction(async (txn) => {
    const [freshJob, gig] = await Promise.all([txn.get(jobRef), txn.get(gigRef)]);
    if (!gig.exists || freshJob.data()?.orderCountedAt || gig.data()!.agentOrgId === job.orgId) return false;
    txn.update(jobRef, { orderCountedAt: FieldValue.serverTimestamp() });
    txn.update(gigRef, { orderCount: FieldValue.increment(1) });
    return true;
  });
  return Response.json({ ok: true, counted });
}
