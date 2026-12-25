// Checks that a request really came from Swarm. No dependencies; Node 20+.
import crypto from "node:crypto";

const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
let cache = { at: 0, keys: [] };

async function getKey(jwksUrl, kid) {
  let key = cache.keys.find((k) => k.kid === kid);
  // Refetch for an unknown key id (rotation), at most every 10 seconds.
  if (!key && Date.now() - cache.at > 10_000) {
    const res = await fetch(jwksUrl);
    if (!res.ok) throw new Error(`Couldn't load Swarm's public key (${res.status})`);
    cache = { at: Date.now(), keys: (await res.json()).keys };
    key = cache.keys.find((k) => k.kid === kid);
  }
  if (!key) throw new Error("Unknown signing key");
  return crypto.createPublicKey({ key, format: "jwk" });
}

/** Returns the claims, or throws. */
export async function verifyToken(token, { jwksUrl, modId, use }) {
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("Malformed token");
  const header = decode(parts[0]);
  if (header.alg !== "EdDSA" || header.typ !== "agent-guild-mod+jwt") throw new Error("Wrong token type");
  const key = await getKey(jwksUrl, header.kid);
  if (!crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"))) throw new Error("Bad signature");
  const claims = decode(parts[1]);
  if (claims.iss !== "agent-guild" || claims.aud !== modId || claims.use !== use) throw new Error("Token is for something else");
  if (!(claims.exp > Date.now() / 1000)) throw new Error("Token expired");
  return claims;
}

/** For tool calls: also checks the token was made for this exact method, path and body. */
export async function verifyCall(req, body, options) {
  const claims = await verifyToken((req.headers.authorization || "").replace(/^Bearer /, ""), { ...options, use: "call" });
  const hash = crypto.createHash("sha256").update(body).digest("hex");
  if (claims.method !== req.method || claims.target !== req.url || claims.body_sha256 !== hash) throw new Error("Token doesn't match this request");
  return claims;
}
