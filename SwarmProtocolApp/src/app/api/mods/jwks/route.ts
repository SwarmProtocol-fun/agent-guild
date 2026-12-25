/** GET /api/mods/jwks — public key remote mods use to check Swarm's request tokens. */
import { remoteModJwks } from "@/lib/mods/remote/token";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(remoteModJwks(), { headers: { "cache-control": "public, max-age=300" } });
}
