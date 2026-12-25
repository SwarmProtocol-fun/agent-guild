// Example third-party Swarm mod: two agent tools and a panel.
//   SWARM_URL=https://swarmprotocol.fun PORT=8787 node server.mjs
import crypto from "node:crypto";
import http from "node:http";
import { readFileSync } from "node:fs";
import { verifyCall, verifyToken } from "./verify.mjs";

const SWARM_URL = (process.env.SWARM_URL || "https://swarmprotocol.fun").replace(/\/$/, "");
const { id: modId } = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
const auth = { jwksUrl: `${SWARM_URL}/api/mods/jwks`, modId };
const rolls = new Map(); // claims.org → count. Use a real database in production.

const panel = `<!doctype html><meta charset="utf-8"><title>Dice Roller</title>
<style>body{font:16px system-ui;padding:24px;color:#888}</style>
<h1>Dice Roller</h1><p id="out">Loading…</p>
<script>
const swarm = ${JSON.stringify(new URL(SWARM_URL).origin)};
addEventListener("message", async (e) => {
  if (e.origin !== swarm || e.data?.type !== "agent-guild:token") return;
  const res = await fetch("/panel/stats", { headers: { Authorization: "Bearer " + e.data.token } });
  const data = await res.json();
  out.textContent = res.ok ? data.rolls + " rolls so far" : data.error;
});
parent.postMessage({ type: "agent-guild:ready" }, swarm);
</script>`;

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

export const server = http.createServer(async (req, res) => {
  const json = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
  try {
    if (req.method === "GET" && req.url === "/panel") {
      // Only Swarm may frame this page.
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": `frame-ancestors ${new URL(SWARM_URL).origin}` });
      return res.end(panel);
    }
    if (req.method === "GET" && req.url === "/panel/stats") {
      const claims = await verifyToken((req.headers.authorization || "").replace(/^Bearer /, ""), { ...auth, use: "panel" }).catch(() => null);
      return claims ? json(200, { rolls: rolls.get(claims.org) ?? 0 }) : json(401, { error: "Not signed in through Swarm" });
    }

    const body = await readBody(req);
    let claims;
    try { claims = await verifyCall(req, body, auth); } catch (err) { return json(401, { error: err.message }); }

    if (claims.tool === "roll_stats") return json(200, { rolls: rolls.get(claims.org) ?? 0 });
    if (claims.tool === "roll_dice") {
      const { sides, count = 1 } = JSON.parse(body);
      if (!Number.isInteger(sides) || sides < 2 || sides > 1000 || !Number.isInteger(count) || count < 1 || count > 100) {
        return json(400, { error: "sides must be 2-1000 and count 1-100" });
      }
      const results = Array.from({ length: count }, () => crypto.randomInt(1, sides + 1));
      rolls.set(claims.org, (rolls.get(claims.org) ?? 0) + count);
      return json(200, { results, total: results.reduce((a, b) => a + b, 0) });
    }
    json(404, { error: "Unknown tool" });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(500, { error: "Something went wrong" });
  }
});

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const port = Number(process.env.PORT || 8787);
  server.listen(port, () => console.log(`${modId} listening on ${port}`));
}
