/**
 * Netlify scheduled function — hourly rollback of temporary credit overrides
 * past their expiry date, by calling POST /api/cron/override-expiry with the
 * internal service secret.
 *
 * Requires INTERNAL_SERVICE_SECRET in the site's environment. URL is set by
 * Netlify automatically. Not on Netlify? Any scheduler works — e.g.
 *   curl -X POST "$SITE/api/cron/override-expiry" -H "x-service-secret: $INTERNAL_SERVICE_SECRET"
 */
export default async function handler(): Promise<Response> {
    const site = process.env.URL;
    const secret = process.env.INTERNAL_SERVICE_SECRET;
    if (!site || !secret) {
        console.error("[override-expiry] URL or INTERNAL_SERVICE_SECRET not set — skipping");
        return new Response("not configured", { status: 500 });
    }
    const res = await fetch(`${site}/api/cron/override-expiry`, {
        method: "POST",
        headers: { "x-service-secret": secret },
    });
    const body = await res.text();
    console.log(`[override-expiry] ${res.status} ${body.slice(0, 500)}`);
    return new Response(body, { status: res.status });
}

export const config = { schedule: "@hourly" };
