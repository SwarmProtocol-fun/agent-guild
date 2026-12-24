/**
 * POST /api/cron/override-expiry — Roll back temporary credit overrides past their expiry date
 *
 * Auth: internal service secret (the hourly Netlify function
 * netlify/functions/override-expiry.mts) or a platform admin.
 * See lib/credit-ops/override.ts::expireTemporaryOverrides.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireInternalService, requirePlatformAdmin } from "@/lib/auth-guard";
import { expireTemporaryOverrides } from "@/lib/credit-ops/override";

export async function POST(req: NextRequest) {
  if (!requirePlatformAdmin(req).ok && !requireInternalService(req).ok) {
    return NextResponse.json({ error: "Platform admin or internal service secret required" }, { status: 403 });
  }
  try {
    const result = await expireTemporaryOverrides();
    console.log(`[override-expiry] expired=${result.expired.length} errors=${result.errors.length}`);
    return NextResponse.json(result, { status: result.errors.length > 0 ? 207 : 200 });
  } catch (error) {
    console.error("[override-expiry] Fatal error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Sweep failed" }, { status: 500 });
  }
}
