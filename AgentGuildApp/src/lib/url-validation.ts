/**
 * URL validation utilities — SSRF protection
 *
 * Prevents server-side request forgery by blocking requests to private/reserved
 * IP ranges and requiring HTTPS for callback/webhook URLs.
 */
import net from "node:net";
import { isPrivateAddress } from "@/lib/vault/egress";

/**
 * Whether a hostname is, on its face, private or internal. This is an early
 * check for a clear error message; sendUpstream() repeats it on the resolved
 * address when the request is actually made.
 */
export function isPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "localhost" || h === "metadata" || /\.(local|internal|localhost)$/.test(h)) return true;
  return net.isIP(h) !== 0 && isPrivateAddress(h);
}

/** Validate a webhook/callback URL — must be HTTPS and not target private networks */
export function validateCallbackUrl(
  url: string,
): { ok: true; parsed: URL } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: "Invalid URL" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "URL must use HTTPS" };
  }

  if (isPrivateHostname(parsed.hostname)) {
    return { ok: false, error: "URL cannot target private networks" };
  }

  return { ok: true, parsed };
}
