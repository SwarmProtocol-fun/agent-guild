/**
 * Next.js Middleware — Server-side session validation.
 *
 * Runs on every matched route BEFORE rendering.
 * Validates the `agent_guild_session` JWT cookie and injects session headers
 * for downstream API routes and server components.
 *
 * Protected dashboard routes redirect to "/" if no valid session.
 * API routes that need auth get a 401 response.
 */
import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { getClientIp } from "@/lib/client-ip";
import { isSessionRevoked } from "@/lib/session-revocation";
import { isHiddenRoute } from "@/lib/hidden-features";

const SESSION_COOKIE = "agent_guild_session";

// ── Rate limiting for /api/v1/* mutations ──────────────────
// @upstash/ratelimit + @upstash/redis were installed as dependencies but
// never wired up anywhere — every /api/v1/* mutating request (purchase,
// publish, credit-ops, webhooks, ...) was unrate-limited. Sliding window,
// per-IP, applied here in middleware so it covers all ~70 v1 routes
// uniformly rather than requiring each route handler to opt in.
const RATE_LIMIT_MAX = parseInt(process.env.API_V1_RATE_LIMIT_MAX || "30", 10);
const RATE_LIMIT_WINDOW = (process.env.API_V1_RATE_LIMIT_WINDOW || "10 s") as `${number} ${"ms" | "s" | "m" | "h" | "d"}`;

const upstashConfigured = !!(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
);

if (!upstashConfigured && process.env.NODE_ENV === "production") {
  console.error(
    "[middleware] UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not set: logged-out sessions stay valid until they expire, and rate limits are per instance only.",
  );
}

const ratelimit = upstashConfigured
  ? new Ratelimit({
      redis: Redis.fromEnv(),
      limiter: Ratelimit.slidingWindow(RATE_LIMIT_MAX, RATE_LIMIT_WINDOW),
      prefix: "ratelimit:api-v1",
      analytics: false,
    })
  : null;

/** Best-effort in-memory fallback for when Upstash isn't configured (e.g. local dev). Not distributed across instances. */
const memoryLimitState = new Map<string, { count: number; windowStart: number }>();
const MEMORY_WINDOW_MS = 10_000;

function checkMemoryRateLimit(key: string): boolean {
  const now = Date.now();
  let entry = memoryLimitState.get(key);
  if (!entry || now - entry.windowStart > MEMORY_WINDOW_MS) {
    entry = { count: 0, windowStart: now };
  }
  entry.count++;
  memoryLimitState.set(key, entry);
  if (memoryLimitState.size > 5000) {
    for (const [k, v] of memoryLimitState) {
      if (now - v.windowStart > MEMORY_WINDOW_MS * 2) memoryLimitState.delete(k);
    }
  }
  return entry.count <= RATE_LIMIT_MAX;
}

// ── Security Headers ──────────────────────────────────────
// Applied to all SSR responses. Netlify [[headers]] only cover
// static assets — SSR pages served by serverless functions need
// these set here in the middleware.
const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "SAMEORIGIN",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-eval' 'unsafe-inline' https://*.google.com https://*.gstatic.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com https://fonts.reown.com data:",
    "img-src 'self' data: blob: https: http:",
    // blob: — DimSim's GLTFLoader decodes embedded model textures through blob: URLs (public/dimsim)
    "connect-src 'self' blob: https: wss:",
    "frame-src 'self' https://verify.walletconnect.com https://verify.walletconnect.org https://secure.walletconnect.com https://secure.walletconnect.org https://accounts.google.com",
    "media-src 'self' data: blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; "),
};

function getSecret(): Uint8Array {
  const raw = process.env.SESSION_SECRET;
  if (!raw || raw.length < 32) {
    throw new Error(
      "SESSION_SECRET env var must be set (min 32 chars). " +
      "Generate one with: openssl rand -hex 32"
    );
  }
  return new TextEncoder().encode(raw);
}

/** Routes that require a valid session to access */
const PROTECTED_PAGE_PREFIXES = [
  "/dashboard",
  "/agents",
  "/agent-guilds",
  "/jobs",
  "/gigs",
  "/discover",
  "/missions",
  "/chat",
  "/settings",
  "/profile",
  "/analytics",
  "/activity",
  "/approvals",
  "/calendar",
  "/cron",
  "/doctor",
  "/gateways",
  "/kanban",
  "/logs",
  "/market",
  "/memory",
  "/summaries",
  "/metrics",
  "/onboarding",
  "/operators",
  "/organizations",
  "/agent-guild",
  "/usage",
  "/compute",
];

/**
 * API routes that answer without a session: they are public, or authenticate
 * the caller themselves (agent signature, service secret, webhook HMAC).
 * Every other /api route gets a 401 here when there is no session, so a
 * handler that forgets its own check is not open to the internet.
 */
const PUBLIC_API_PREFIXES = [
  "/api/auth",
  "/api/webhooks",
  "/api/v1",
  "/api/cron-jobs",
  "/api/health",
  "/api/mods",
  "/api/nft",
  "/api/workflows/webhook",
  "/api/compute/templates", // gallery; handlers hide private templates
];

function isPublicApi(pathname: string): boolean {
  return PUBLIC_API_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * The request carries a credential only its route handler can check (service
 * or platform secret, agent key or signature). It is let through, not trusted.
 */
function hasOwnCredential(req: NextRequest): boolean {
  const q = req.nextUrl.searchParams;
  return (
    ["authorization", "x-service-secret", "x-platform-secret", "x-internal-secret", "x-api-key"].some((h) => req.headers.has(h)) ||
    q.has("sig") ||
    q.has("apiKey")
  );
}

interface SessionPayload {
  sub: string;
  sid: string;
  role: string;
}

async function verifyToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret());
    return payload as unknown as SessionPayload;
  } catch {
    return null;
  }
}

/** Headers route handlers trust as the verified session — only middleware may set them. */
const SESSION_HEADERS = ["x-wallet-address", "x-session-address", "x-session-role", "x-session-id"];

function stripSessionHeaders(headers: Headers): Headers {
  const clean = new Headers(headers);
  for (const h of SESSION_HEADERS) clean.delete(h);
  return clean;
}

/** Apply security headers to a response */
function withSecurityHeaders(res: NextResponse): NextResponse {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.headers.set(key, value);
  }
  return res;
}

const MAX_BODY_BYTES = 2_000_000; // 2MB global limit for API routes

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Skip public assets and Next.js internals. API paths never take this
  // shortcut: a dynamic segment can contain a dot (/api/memory/x/daily/2026.10.05),
  // and skipping here would hand the route raw client headers — a spoofed
  // x-wallet-address / x-session-role: platform_admin — with no rate limit.
  // Session headers are stripped even here, so they can never pass through.
  if (
    !pathname.startsWith("/api/") &&
    (pathname.startsWith("/_next") ||
      pathname.startsWith("/favicon") ||
      pathname.includes("."))
  ) {
    return withSecurityHeaders(
      NextResponse.next({ request: { headers: stripSessionHeaders(req.headers) } })
    );
  }

  // Enforce body-size limit on API routes
  if (pathname.startsWith("/api/")) {
    const contentLength = req.headers.get("content-length");
    if (contentLength && parseInt(contentLength, 10) > MAX_BODY_BYTES) {
      return withSecurityHeaders(
        NextResponse.json(
          { error: `Request body too large (max ${MAX_BODY_BYTES / 1_000_000}MB)` },
          { status: 413 }
        )
      );
    }
  }

  // Rate limit mutating /api/v1/* and /api/mods/* requests, keyed by client
  // IP. Mod routes (handleModRequest in src/lib/mods/runtime.ts) have no
  // rate limiting of their own — without this they were the one mutating
  // API surface completely exempt from it.
  if (
    (pathname.startsWith("/api/v1") || pathname.startsWith("/api/mods")) &&
    ["POST", "PUT", "PATCH", "DELETE"].includes(req.method)
  ) {
    const ip = getClientIp(req);
    const allowed = ratelimit
      ? (await ratelimit.limit(`${ip}:${pathname}`)).success
      : checkMemoryRateLimit(`${ip}:${pathname}`);
    if (!allowed) {
      return withSecurityHeaders(
        NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 })
      );
    }
  }

  // Read session cookie
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const verified = token ? await verifyToken(token) : null;
  // A logged-out session's JWT still verifies until it expires.
  const session = verified && !(await isSessionRevoked(verified.sid)) ? verified : null;

  // Inject session headers into the REQUEST so API route handlers can read them.
  // Strip any client-supplied values first — otherwise an unauthenticated caller
  // could set x-wallet-address themselves and impersonate any wallet. This MUST
  // run before the public-route early-return below: /api/v1/* is public (agents
  // authenticate via their own signature scheme) but its route handlers still
  // read these headers for session-based operator auth, so spoofed headers must
  // never reach them.
  const requestHeaders = stripSessionHeaders(req.headers);
  if (session) {
    requestHeaders.set("x-wallet-address", session.sub);
    requestHeaders.set("x-session-address", session.sub);
    requestHeaders.set("x-session-role", session.role);
    requestHeaders.set("x-session-id", session.sid);
  }

  // Check if this is a public API route — pass through, but with the
  // sanitized/re-signed headers computed above, not the raw client headers.
  if (isPublicApi(pathname)) {
    return withSecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } })
    );
  }

  if (
    pathname.startsWith("/api/") &&
    !session &&
    req.method !== "OPTIONS" &&
    !hasOwnCredential(req) &&
    // Local development: the workspace-files route does its own localhost check.
    !(process.env.NODE_ENV === "development" && pathname === "/api/workspace-files")
  ) {
    return withSecurityHeaders(NextResponse.json({ error: "Authentication required" }, { status: 401 }));
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  // Also mirror to response headers for client-side consumption
  if (session) {
    response.headers.set("x-session-address", session.sub);
    response.headers.set("x-session-role", session.role);
    response.headers.set("x-session-id", session.sid);
  }

  // Features hidden until fully tested (lib/hidden-features) — pages only;
  // their APIs stay up so existing data and agents keep working.
  if (!pathname.startsWith("/api/") && isHiddenRoute(pathname)) {
    return withSecurityHeaders(NextResponse.redirect(new URL("/dashboard", req.url)));
  }

  // Check protected page routes
  const isProtectedPage = PROTECTED_PAGE_PREFIXES.some((p) =>
    pathname.startsWith(p)
  );

  if (isProtectedPage && !session) {
    // No valid session — redirect to landing page
    const loginUrl = new URL("/", req.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }

  return withSecurityHeaders(response);
}

export const config = {
  matcher: [
    // Every API path, with no file-extension exception: skipping one (say
    // /api/admin/credit-policy/org/x.png) would hand the handler forged
    // session headers.
    "/api/:path*",
    /*
     * Match all other paths except:
     * - _next (static files)
     * - favicon.ico
     * - public files with extensions (images, etc.)
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf|eot)$).*)",
  ],
};
