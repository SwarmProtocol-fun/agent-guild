/**
 * Remote mod manifest — the contract for third-party mods.
 *
 * A remote mod runs on its developer's own server. Swarm never executes its
 * code: it proxies declared tool calls to `baseUrl` (see ./runtime.ts) and
 * shows its panels in a sandboxed iframe. Pure module, safe in the browser.
 */
import { canonicalJson } from "@/lib/mod-integrity";

export const REMOTE_API_VERSION = 1;

/** Remote ids live in their own namespace so they can never shadow a bundled mod. */
export const REMOTE_ID_RE = /^x-[a-z0-9]+(-[a-z0-9]+)*$/;
export const isRemoteModId = (id: string): boolean => id.startsWith("x-");

/** What an org can let a remote mod learn. Without these it only gets per-mod pseudonyms. */
export const REMOTE_PERMISSIONS = {
  "agent:identity": "See the real ID of the agent making each call",
  "org:identity": "See your organization's real ID",
  "user:wallet": "See the wallet address of the person using it",
} as const;
export type RemotePermission = keyof typeof REMOTE_PERMISSIONS;

export interface RemoteTool {
  name: string;
  description: string;
  method: "GET" | "POST";
  /** "/forecast/{city}" — {params} come from the tool input. */
  path: string;
  input_schema: Record<string, unknown>;
}

export interface RemotePanel {
  id: string;
  title: string;
  icon?: string;
  /** Page on baseUrl shown in the iframe. */
  path: string;
}

export interface RemoteManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  agentGuildApi: number;
  baseUrl: string;
  permissions: RemotePermission[];
  tools: RemoteTool[];
  panels: RemotePanel[];
}

/** Query params the dispatcher uses itself; stripped before forwarding, so tools can't declare them. */
export const RESERVED_PARAMS = ["agent", "sig", "ts", "agentId", "apiKey", "orgId"] as const;

const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SEGMENT_RE = /^(?:[A-Za-z0-9._~-]+|\{[A-Za-z_]\w*\})$/;
const MAX_MANIFEST_BYTES = 64_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function checkText(v: unknown, label: string, max: number, errors: string[]): string {
  if (typeof v !== "string" || !v.trim()) { errors.push(`${label} is required`); return ""; }
  if (v.length > max) errors.push(`${label} is longer than ${max} characters`);
  return v.trim();
}

function pathProblem(path: unknown, allowParams: boolean): string | null {
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 200) return "must start with / (max 200 characters)";
  const segments = path.slice(1).split("/");
  if (path === "/") return allowParams ? "must not be the root" : null;
  for (const s of segments) {
    if (!SEGMENT_RE.test(s) || s === "." || s === "..") return `has an invalid segment "${s}"`;
    if (!allowParams && s.startsWith("{")) return "can't contain {params}";
  }
  return null;
}

function baseUrlProblem(raw: unknown, allowInsecure: boolean): string | null {
  let url: URL;
  try { url = new URL(String(raw)); } catch { return "baseUrl must be a full URL"; }
  if (url.username || url.password) return "baseUrl can't contain credentials";
  if (url.search || url.hash) return "baseUrl can't contain a query or fragment";
  if (allowInsecure) return ["http:", "https:"].includes(url.protocol) ? null : "baseUrl must be http(s)";
  if (url.protocol !== "https:") return "baseUrl must use https";
  if (url.port) return "baseUrl must use the default https port";
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return "baseUrl must use a domain name, not an IP address";
  if (!host.includes(".") || /\.(localhost|local|internal)$/.test(host)) return "baseUrl must be a public domain";
  return null;
}

export type ManifestResult = { ok: true; manifest: RemoteManifest } | { ok: false; errors: string[] };

/**
 * Check a submitted manifest and rebuild it from known fields only, so what a
 * reviewer sees is all there is.
 */
export function parseRemoteManifest(input: unknown, opts: { allowInsecure?: boolean } = {}): ManifestResult {
  if (!isObj(input)) return { ok: false, errors: ["manifest must be a JSON object"] };
  const errors: string[] = [];

  const id = typeof input.id === "string" ? input.id : "";
  if (!REMOTE_ID_RE.test(id) || id.length > 64) errors.push('id must be kebab-case and start with "x-" (max 64 characters)');
  const name = checkText(input.name, "name", 100, errors);
  const description = checkText(input.description, "description", 2000, errors);
  const version = typeof input.version === "string" ? input.version : "";
  if (!SEMVER_RE.test(version)) errors.push("version must look like 1.0.0");
  if (input.agentGuildApi !== REMOTE_API_VERSION) errors.push(`agentGuildApi must be ${REMOTE_API_VERSION}`);

  const urlError = baseUrlProblem(input.baseUrl, !!opts.allowInsecure);
  if (urlError) errors.push(urlError);
  const baseUrl = urlError ? "" : new URL(String(input.baseUrl)).href.replace(/\/+$/, "");

  const permissions: RemotePermission[] = [];
  if (!Array.isArray(input.permissions)) errors.push("permissions must be an array (use [] for none)");
  else for (const p of input.permissions) {
    if (typeof p !== "string" || !Object.hasOwn(REMOTE_PERMISSIONS, p)) errors.push(`unknown permission "${p}" (known: ${Object.keys(REMOTE_PERMISSIONS).join(", ")})`);
    else if (!permissions.includes(p as RemotePermission)) permissions.push(p as RemotePermission);
  }

  const reserved = new Set<string>(RESERVED_PARAMS);
  const tools: RemoteTool[] = [];
  const rawTools = input.tools ?? [];
  if (!Array.isArray(rawTools) || rawTools.length > 64) errors.push("tools must be an array of at most 64");
  else {
    const names = new Set<string>();
    const routes = new Set<string>();
    for (const t of rawTools) {
      if (!isObj(t)) { errors.push("each tool must be an object"); continue; }
      const label = `tool "${t.name}"`;
      if (typeof t.name !== "string" || !TOOL_NAME_RE.test(t.name)) errors.push(`${label}: name must be snake_case`);
      else if (names.has(t.name)) errors.push(`${label} is declared twice`);
      else names.add(t.name);
      const toolDescription = checkText(t.description, `${label} description`, 1000, errors);
      if (t.method !== "GET" && t.method !== "POST") errors.push(`${label}: method must be GET or POST`);
      const problem = pathProblem(t.path, true);
      if (problem) { errors.push(`${label}: path ${problem}`); continue; }
      const path = t.path as string;
      if (path === "/agent/tools") errors.push(`${label}: /agent/tools is served by Swarm`);
      const route = `${t.method} ${path.replace(/\{\w+\}/g, "{}")}`;
      if (routes.has(route)) errors.push(`${label}: another tool already uses ${t.method} ${path}`);
      routes.add(route);
      const schema = t.input_schema ?? { type: "object", properties: {} };
      if (!isObj(schema) || (schema.properties !== undefined && !isObj(schema.properties))) { errors.push(`${label}: input_schema must be a JSON schema object`); continue; }
      const params = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      for (const key of new Set([...params, ...Object.keys((schema.properties as Obj) ?? {})])) {
        if (reserved.has(key)) errors.push(`${label}: "${key}" is a reserved input name`);
      }
      tools.push({ name: String(t.name), description: toolDescription, method: t.method as "GET" | "POST", path, input_schema: schema });
    }
  }

  const panels: RemotePanel[] = [];
  const rawPanels = input.panels ?? [];
  if (!Array.isArray(rawPanels) || rawPanels.length > 8) errors.push("panels must be an array of at most 8");
  else {
    const seen = new Set<string>();
    for (const p of rawPanels) {
      if (!isObj(p)) { errors.push("each panel must be an object"); continue; }
      if (typeof p.id !== "string" || !KEBAB_RE.test(p.id)) errors.push(`panel id "${p.id}" must be kebab-case`);
      else if (seen.has(p.id)) errors.push(`duplicate panel id "${p.id}"`);
      else seen.add(p.id);
      const title = checkText(p.title, `panel "${p.id}" title`, 60, errors);
      const problem = pathProblem(p.path, false);
      if (problem) errors.push(`panel "${p.id}": path ${problem}`);
      panels.push({ id: String(p.id), title, ...(typeof p.icon === "string" ? { icon: p.icon.slice(0, 40) } : {}), path: String(p.path) });
    }
  }
  if (!errors.length && !tools.length && !panels.length) errors.push("declare at least one tool or panel");

  const manifest: RemoteManifest = { id, name, version, description, agentGuildApi: REMOTE_API_VERSION, baseUrl, permissions, tools, panels };
  if (!errors.length && canonicalJson(manifest).length > MAX_MANIFEST_BYTES) errors.push(`manifest is larger than ${MAX_MANIFEST_BYTES / 1000} KB`);
  return errors.length ? { ok: false, errors } : { ok: true, manifest };
}

/** True when `next` is a higher x.y.z than `current`. */
export function isNewerVersion(next: string, current: string): boolean {
  const a = next.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
