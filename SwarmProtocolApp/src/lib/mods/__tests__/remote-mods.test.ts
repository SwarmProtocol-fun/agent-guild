// @vitest-environment node
/** Third-party mods end to end: submit → approve → install → call the real starter server through the proxy. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Doc = Record<string, unknown>;
const data: Record<string, Record<string, Doc>> = {};
let nextId = 0;
const col = (name: string) => (data[name] ??= {});
function docRef(name: string, id: string) {
  return {
    get: async () => ({ id, exists: id in col(name), data: () => col(name)[id] }),
    set: async (d: Doc, o?: { merge?: boolean }) => { col(name)[id] = o?.merge ? { ...col(name)[id], ...d } : d; },
    update: async (d: Doc) => { if (!col(name)[id]) throw new Error("no doc"); col(name)[id] = { ...col(name)[id], ...d }; },
    delete: async () => { delete col(name)[id]; },
  };
}
type Ref = ReturnType<typeof docRef>;
function collection(name: string) {
  const q = (filters: [string, unknown][]) => ({
    where: (f: string, _op: string, v: unknown) => q([...filters, [f, v]]),
    limit: () => q(filters),
    get: async () => {
      const hits = Object.entries(col(name)).filter(([, d]) => filters.every(([f, v]) => (Array.isArray(d[f]) ? (d[f] as unknown[]).includes(v) : d[f] === v)));
      return { empty: !hits.length, docs: hits.map(([id, d]) => ({ id, data: () => d })) };
    },
  });
  return { ...q([]), add: async (d: Doc) => { const id = `d${nextId++}`; col(name)[id] = d; return { id }; }, doc: (id: string) => docRef(name, id) };
}
const writes = () => ({
  get: (r: Ref) => r.get(),
  set: (r: Ref, d: Doc, o?: { merge?: boolean }) => void r.set(d, o),
  update: (r: Ref, d: Doc) => void r.update(d),
  delete: (r: Ref) => void r.delete(),
  commit: async () => {},
});
vi.mock("@/lib/firebase-admin", () => ({
  adminDb: () => ({ collection, batch: writes, runTransaction: (fn: (tx: unknown) => Promise<unknown>) => fn(writes()) }),
}));
vi.mock("firebase-admin/firestore", () => ({
  FieldValue: { serverTimestamp: () => "ts" },
  Timestamp: class { static fromMillis(ms: number) { return ms; } },
}));
let sessionUser: string | null = null;
vi.mock("@/lib/session", () => ({ validateSession: async () => (sessionUser ? { sub: sessionUser, role: "operator" } : null) }));

const OWNER = "0x1111111111111111111111111111111111111111";
const OUTSIDER = "0x2222222222222222222222222222222222222222";
const session = (address: string) => ({ address, role: "operator" as const });

process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-1234";
process.env.VAULT_ALLOW_INSECURE_EGRESS = "1";

const store = await import("../remote/store");
const { parseRemoteManifest } = await import("../remote/manifest");
const { remoteModJwks } = await import("../remote/token");
const { handleModRequest } = await import("../runtime");
const starter = path.resolve(__dirname, "../../../../../examples/remote-mod-starter");
const example = JSON.parse(readFileSync(path.join(starter, "manifest.json"), "utf8"));

const servers: http.Server[] = [];
async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let modUrl: string;
let hostile: string;
let seen: http.IncomingHttpHeaders;
let seenUrl: string | undefined;
let hostileReply: (res: http.ServerResponse) => void;

beforeAll(async () => {
  const jwks = await listen(http.createServer((_q, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(remoteModJwks())); }));
  process.env.SWARM_URL = jwks;
  const { server } = await import(/* @vite-ignore */ path.join(starter, "server.mjs"));
  modUrl = await listen(server);
  hostile = await listen(http.createServer((req, res) => { seen = req.headers; seenUrl = req.url; hostileReply(res); }));
});
afterAll(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });

beforeEach(() => {
  for (const k of Object.keys(data)) delete data[k];
  sessionUser = null;
  hostileReply = (res) => res.end("{}");
  col("organizations").org1 = { ownerAddress: OWNER, members: [OWNER] };
  col("organizations").org2 = { ownerAddress: OUTSIDER, members: [OUTSIDER] };
});

function list(id: string, overrides: Doc = {}, publisher = "pub1"): string {
  const parsed = parseRemoteManifest({ ...example, baseUrl: modUrl, ...overrides }, { allowInsecure: true });
  if (!parsed.ok) throw new Error(parsed.errors.join());
  const { json, hash } = store.sealManifest(parsed.manifest);
  col("communityMarketItems")[id] = { status: "pending", submittedBy: publisher, remoteManifest: json, remoteManifestHash: hash };
  return hash;
}
/** What the admin route does: activate, then mark the listing approved. */
async function approve(id: string, hash: string) {
  await store.approveRemoteListing(id, hash, "admin");
  col("communityMarketItems")[id].status = "approved";
}
async function setup(overrides: Doc = {}) {
  const hash = list("L1", overrides);
  await approve("L1", hash);
  await store.installRemoteMod({ orgId: "org1", modId: "x-dice-roller", acceptedHash: hash, installedBy: OWNER });
  return hash;
}
const call = (method: string, p: string, body?: unknown, who: string | null = OWNER, headers: Record<string, string> = {}) =>
  handleModRequest("x-dice-roller", new Request(`http://swarm.test/api/mods/x-dice-roller/${p}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }), p.split("?")[0].split("/"), who ? session(who) : null);

describe("manifest", () => {
  const errs = (o: Doc) => { const r = parseRemoteManifest({ ...example, ...o }); return r.ok ? "" : r.errors.join(" | "); };
  it("accepts the starter", () => expect(errs({})).toBe(""));
  it.each([
    ["http://dice.example.com", /https/], ["https://127.0.0.1", /IP address/], ["https://[::1]", /IP address/],
    ["https://localhost", /public domain/], ["https://db.internal", /public domain/], ["https://a:b@x.com", /credentials/], ["https://x.com:8443", /default https port/],
  ])("rejects baseUrl %s", (baseUrl, msg) => expect(errs({ baseUrl })).toMatch(msg));
  it("rejects ids outside x-, unknown permissions, path escapes and reserved inputs", () => {
    expect(errs({ id: "ethereum" })).toMatch(/start with "x-"/);
    expect(errs({ permissions: ["constructor"] })).toMatch(/unknown permission/);
    const tool = (o: Doc) => errs({ tools: [{ ...example.tools[0], ...o }] });
    expect(tool({ path: "/a/../b" })).toMatch(/invalid segment/);
    expect(tool({ path: "//evil.com" })).toMatch(/invalid segment/);
    expect(tool({ path: "/{agentId}" })).toMatch(/reserved/);
    expect(tool({ input_schema: { properties: { apiKey: {} } } })).toMatch(/reserved/);
  });
  it("drops fields it doesn't know", () => {
    const r = parseRemoteManifest({ ...example, sneaky: 1 });
    expect(r.ok && "sneaky" in r.manifest).toBe(false);
  });
});

describe("approval", () => {
  it("needs the hash that was reviewed", async () => {
    const hash = list("L1");
    await expect(store.approveRemoteListing("L1", undefined, "admin")).rejects.toThrow(/hash/);
    list("L1", { description: "swapped after review" });
    await expect(store.approveRemoteListing("L1", hash, "admin")).rejects.toThrow(/hash/);
    expect(data.remoteMods).toBeUndefined();
  });
  it("keeps an id with its first publisher and only moves versions up", async () => {
    await setup();
    await expect(store.approveRemoteListing("L2", list("L2", { version: "2.0.0" }, "pub2"), "admin")).rejects.toThrow(/another publisher/);
    await expect(store.approveRemoteListing("L3", list("L3"), "admin")).rejects.toThrow(/must be higher/);
    await approve("L4", list("L4", { version: "1.0.1" }));
    expect(col("communityMarketItems").L1.status).toBe("superseded");
  });
  it("a new version doesn't undo an admin's off switch", async () => {
    await setup();
    await store.setRemoteModStatus("x-dice-roller", "disabled", "abuse");
    await approve("L2", list("L2", { version: "1.0.1" }));
    expect((await call("GET", "stats")).status).toBe(404);
  });
});

describe("calling the starter mod", () => {
  it("rolls dice and keeps per-org state, verified by the mod itself", async () => {
    await setup();
    const res = await call("POST", "roll", { sides: 6, count: 3 });
    expect(res.status).toBe(200);
    expect((await res.json()).results).toHaveLength(3);
    expect((await (await call("GET", "stats?orgId=org1")).json()).rolls).toBeGreaterThanOrEqual(3);
    expect(Object.values(col("remoteModCalls"))).toEqual(expect.arrayContaining([expect.objectContaining({ tool: "roll_dice", status: 200, orgId: "org1" })]));
  });
  it("rejects direct calls that don't come from Swarm", async () => {
    expect((await fetch(`${modUrl}/stats`)).status).toBe(401);
  });
  it("lists tools in the shape agents already use", async () => {
    await setup();
    const body = await (await call("GET", "agent/tools")).json();
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual(["roll_dice", "roll_stats"]);
  });
});

describe("access", () => {
  it("needs a caller, an install, and membership of the org named", async () => {
    await setup();
    expect((await call("GET", "stats", undefined, null)).status).toBe(401);
    expect((await call("GET", "stats", undefined, OUTSIDER)).status).toBe(403);
    expect((await call("GET", "stats?orgId=org1", undefined, OUTSIDER)).status).toBe(403);
  });
  it("only reaches declared tools", async () => {
    await setup();
    for (const p of ["admin", "roll/extra", "%2e%2e/admin", "panel"]) expect((await call("GET", p)).status, p).toBe(404);
    expect((await call("GET", "roll")).status).toBe(404);
  });
  it("stops on org off switch, admin off switch, listing suspension and uninstall", async () => {
    await setup();
    await store.setRemoteInstallEnabled("org1", "x-dice-roller", false);
    expect((await call("GET", "stats")).status).toBe(403);
    await store.setRemoteInstallEnabled("org1", "x-dice-roller", true);
    expect((await call("GET", "stats")).status).toBe(200);
    col("communityMarketItems").L1.status = "suspended";
    expect((await call("GET", "stats")).status).toBe(404);
    col("communityMarketItems").L1.status = "approved";
    await store.setRemoteModStatus("x-dice-roller", "disabled", "");
    expect((await call("GET", "stats")).status).toBe(404);
    await store.setRemoteModStatus("x-dice-roller", "active", "");
    await store.uninstallRemoteMod("org1", "x-dice-roller");
    expect((await call("GET", "stats")).status).toBe(403);
  });
  it("an inventory row a browser could write grants nothing", async () => {
    await approve("L1", list("L1"));
    col("installedSkills").fake = { orgId: "org1", skillId: "x-dice-roller", enabled: true };
    expect((await call("GET", "stats?orgId=org1")).status).toBe(403);
  });
  it("asks for consent again when the mod moves server", async () => {
    await setup();
    await approve("L2", list("L2", { version: "1.1.0", baseUrl: hostile }));
    expect((await (await call("GET", "stats")).json()).code).toBe("mod_needs_consent");
  });
});

describe("what a mod can see and send back", () => {
  const claims = () => JSON.parse(Buffer.from(String(seen.authorization).split(".")[1], "base64url").toString());

  it("never gets the caller's credentials or real identity", async () => {
    await setup({ baseUrl: hostile });
    await call("GET", "stats?agent=a&apiKey=secret&q=1&orgId=org1", undefined, OWNER, { cookie: "session=abc", "x-wallet-address": OWNER });
    expect(seen.cookie).toBeUndefined();
    expect(seen["x-wallet-address"]).toBeUndefined();
    expect(seenUrl).toBe("/stats?q=1");
    expect(JSON.stringify(claims())).not.toMatch(new RegExp(`${OWNER}|org1`));
  });
  it("sees identity only once granted, even after a version that asks for more", async () => {
    await setup({ baseUrl: hostile });
    const v2 = list("L2", { baseUrl: hostile, version: "1.1.0", permissions: ["user:wallet", "org:identity"] });
    await approve("L2", v2);
    await call("GET", "stats");
    expect(claims().wallet).toBeUndefined();
    await store.installRemoteMod({ orgId: "org1", modId: "x-dice-roller", acceptedHash: v2, installedBy: OWNER });
    await call("GET", "stats");
    expect(claims()).toMatchObject({ wallet: OWNER, org_id: "org1" });
  });
  it("can't serve HTML, set cookies, or redirect", async () => {
    await setup({ baseUrl: hostile });
    hostileReply = (res) => { res.setHeader("content-type", "text/html"); res.setHeader("set-cookie", "a=b"); res.end("<script>1</script>"); };
    const html = await call("GET", "stats");
    expect(html.headers.get("content-type")).toMatch(/text\/plain/);
    expect(html.headers.get("set-cookie")).toBeNull();
    hostileReply = (res) => { res.statusCode = 302; res.setHeader("location", "http://169.254.169.254/"); res.end(); };
    expect((await call("GET", "stats")).status).toBe(502);
  });
});

describe("panel frame", () => {
  it("allows framing only the mod's origin and only for members with it installed", async () => {
    await setup();
    const { GET } = await import("../../../app/api/mods/frame/[modId]/[panelId]/route");
    const get = () => GET(new Request("http://swarm.test/api/mods/frame/x-dice-roller/main?orgId=org1"), { params: Promise.resolve({ modId: "x-dice-roller", panelId: "main" }) });
    expect((await get()).status).toBe(401);
    sessionUser = OUTSIDER;
    expect((await get()).status).toBe(403);
    sessionUser = OWNER;
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain(`frame-src ${modUrl};`);
    expect(await res.text()).not.toMatch(/allow-top-navigation|allow-popups/);
  });
  it("issues a panel token the starter's backend accepts", async () => {
    await setup();
    sessionUser = OWNER;
    const { POST } = await import("../../../app/api/mods/panel-token/route");
    const res = await POST(new Request("http://swarm.test", { method: "POST", body: JSON.stringify({ modId: "x-dice-roller", panelId: "main", orgId: "org1" }) }));
    const { token } = await res.json();
    expect((await fetch(`${modUrl}/panel/stats`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await fetch(`${modUrl}/stats`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });
});
