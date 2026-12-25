/**
 * Post-login redirect target from the untrusted `?redirect=` param.
 * Only same-site paths are allowed: router.replace() follows absolute URLs,
 * so an unchecked value would let a crafted link send users to another site.
 */
export function safeRedirectPath(target: string | null, fallback = "/dashboard"): string {
  if (!target?.startsWith("/")) return fallback;
  try {
    // Parse as the browser would: "//host", "/\host" and "/<tab>/host" all
    // resolve to another origin.
    const base = "http://same-site.invalid";
    const url = new URL(target, base);
    if (url.origin !== base || url.pathname.startsWith("//")) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}
