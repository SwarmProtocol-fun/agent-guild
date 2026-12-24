/**
 * Outbound HTTP to user-supplied URLs (bindings, workflow API calls, webhooks),
 * with SSRF protection.
 *
 * Uses node:http(s) with a custom `lookup` so the address that was checked is
 * the address that gets connected to — a hostname can't pass the check and
 * then re-resolve to 169.254.169.254 (DNS rebinding). Redirects are never
 * followed: a 3xx is returned to the agent as-is, so the credential can't be
 * bounced to another host.
 *
 * VAULT_ALLOW_INSECURE_EGRESS=1 allows http:// and private addresses. Local
 * development and tests only.
 */

import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import type { UpstreamRequest } from "./policy";

export const EGRESS_TIMEOUT_MS = 20_000;
export const EGRESS_MAX_RESPONSE_BYTES = 1_000_000;

export function insecureEgressAllowed(): boolean {
  return process.env.VAULT_ALLOW_INSECURE_EGRESS === "1" && process.env.NODE_ENV !== "production";
}

const BLOCKED_HOSTNAMES = [/^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /^metadata$/i];

/** The eight 16-bit groups of a valid IPv6 address. */
function ipv6Groups(ip: string): number[] {
  const v = ip.split("%")[0].replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_m, a, b, c, d) =>
    `${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}`);
  const [head, tail] = v.split("::").map((part) => (part ? part.split(":").map((x) => parseInt(x, 16)) : []));
  if (tail === undefined) return head;
  return [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224 // multicast + reserved
    );
  }
  if (net.isIPv6(ip)) {
    // Work on the parsed groups: URL rewrites ::ffff:127.0.0.1 as ::ffff:7f00:1,
    // so matching the text form misses IPv4 addresses embedded in IPv6 ones.
    const g = ipv6Groups(ip);
    if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0 || g[5] === 0xffff)) {
      return isPrivateAddress([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join("."));
    }
    return (
      (g[0] & 0xfe00) === 0xfc00 || // unique local
      (g[0] & 0xff80) === 0xfe80 || // link-local + site-local
      (g[0] & 0xff00) === 0xff00 || // multicast
      (g[0] === 0x64 && g[1] === 0xff9b) || // NAT64
      g[0] === 0x2002 || // 6to4, embeds an IPv4 address
      (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) // Teredo, documentation
    );
  }
  return true; // not an IP at all — refuse
}

export function checkHostname(hostname: string): string | null {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (insecureEgressAllowed()) return null;
  if (BLOCKED_HOSTNAMES.some((re) => re.test(host))) return `Host ${host} is not allowed`;
  if (net.isIP(host) && isPrivateAddress(host)) return `Address ${host} is private`;
  return null;
}

function safeLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "");
    const list = addresses as dns.LookupAddress[];
    if (!insecureEgressAllowed()) {
      const bad = list.find((a) => isPrivateAddress(a.address));
      if (bad) return callback(Object.assign(new Error(`${hostname} resolves to private address ${bad.address}`), { code: "EPRIVATE" }), "");
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

export interface EgressResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
}

export function sendUpstream(req: UpstreamRequest, opts: { timeoutMs?: number } = {}): Promise<EgressResponse> {
  const timeoutMs = Math.min(opts.timeoutMs ?? EGRESS_TIMEOUT_MS, EGRESS_TIMEOUT_MS);
  const hostError = checkHostname(req.url.hostname);
  if (hostError) return Promise.reject(new Error(hostError));
  if (req.url.protocol !== "https:" && !insecureEgressAllowed()) return Promise.reject(new Error("Only https upstreams are allowed"));

  const lib = req.url.protocol === "https:" ? https : http;
  const headers: Record<string, string> = { "user-agent": "agent-guild-vault/1", ...req.headers };
  if (req.body !== undefined) headers["content-length"] = String(Buffer.byteLength(req.body));

  return new Promise((resolve, reject) => {
    const r = lib.request(
      req.url,
      { method: req.method, headers, lookup: safeLookup as never, timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (chunk: Buffer) => {
          if (truncated) return;
          size += chunk.length;
          if (size > EGRESS_MAX_RESPONSE_BYTES) {
            truncated = true;
            chunks.push(chunk.subarray(0, chunk.length - (size - EGRESS_MAX_RESPONSE_BYTES)));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        const finish = () => {
          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) outHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
          }
          resolve({ status: res.statusCode || 0, headers: outHeaders, body: Buffer.concat(chunks).toString("utf8"), truncated });
        };
        res.on("end", finish);
        res.on("close", () => { if (truncated) finish(); });
        res.on("error", (e) => { if (!truncated) reject(e); });
      },
    );
    r.on("timeout", () => r.destroy(new Error(`Upstream timed out after ${timeoutMs / 1000}s`)));
    r.on("error", reject);
    if (req.body !== undefined) r.write(req.body);
    r.end();
  });
}
