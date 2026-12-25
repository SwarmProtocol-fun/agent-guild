#!/usr/bin/env node

/**
 * Swarm Protocol Runtime Bridge — Universal message bridge between Swarm Protocol daemon and any agent runtime.
 *
 * Receives webhook POSTs from `agent-guild daemon --webhook`, forwards to the configured
 * runtime adapter (OpenClaw, Eliza OS, Agent Zero, Hermes, etc.), and sends the
 * runtime's response back to the Swarm Protocol channel.
 *
 * Usage:
 *   node bridge.mjs --runtime <type> --port <port> --runtime-url <url> [options]
 *
 * Examples:
 *   OPENCLAW_GATEWAY_TOKEN=<token> node bridge.mjs --runtime openclaw --port 3777   (Gateway on 127.0.0.1:18789 by default)
 *   node bridge.mjs --runtime eliza --runtime-url http://localhost:3000 --eliza-agent-id <id> --port 3777
 *   node bridge.mjs --runtime agent-zero --runtime-url http://localhost:50001 --port 3777
 *   node bridge.mjs --runtime hermes --runtime-url http://localhost:8000/v1/chat/completions --port 3777
 *   node bridge.mjs --runtime grok --port 3777   (uses https://api.x.ai/v1/responses by default)
 *   node bridge.mjs --runtime generic --runtime-url http://localhost:5000/message --port 3777
 *
 * Environment Variables (alternative to CLI flags):
 *   BRIDGE_PORT           — HTTP port (default: 3777)
 *   BRIDGE_RUNTIME        — Runtime type
 *   BRIDGE_RUNTIME_URL    — Runtime endpoint
 *   BRIDGE_WEBHOOK_SECRET — HMAC secret for verifying inbound Swarm Protocol webhooks
 *   AGENT_GUILD_HUB_URL         — Swarm Protocol hub URL (default: https://swarmprotocol.fun)
 *   AGENT_GUILD_AGENT_ID        — Agent ID for replies
 *   AGENT_GUILD_API_KEY         — API key for replies (simple auth)
 *   ELIZA_AGENT_ID        — Eliza OS agent ID
 *   RUNTIME_API_KEY       — API key for the runtime (if required)
 *   XAI_API_KEY           — xAI/Grok API key (used as RUNTIME_API_KEY when --runtime grok)
 *   OPENCLAW_GATEWAY_TOKEN — OpenClaw Gateway token (used as RUNTIME_API_KEY when --runtime openclaw)
 *   OPENCLAW_MODEL        — OpenClaw agent target (default: openclaw/default)
 *   XAI_MODEL             — Grok model name (default: grok-4.7)
 */

import http from "node:http";
import crypto from "node:crypto";
import { readFileSync, existsSync, accessSync, constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
// Same identity lookup as swarmprotocol.mjs: a pointer beside this copy (or in
// ~/.agent-guild when run from somewhere like /tmp) names the agent, whose
// keys and config live in ~/.agent-guild/<agentId>/.
const AGENT_GUILD_HOME = join(process.env.HOME || process.env.USERPROFILE || homedir(), ".agent-guild");
const RAW_SKILL_DIR = join(__dirname, "..");
const SKILL_DIR = (() => {
  if (RAW_SKILL_DIR === "/") return AGENT_GUILD_HOME;
  try { accessSync(RAW_SKILL_DIR, fsConstants.W_OK); return RAW_SKILL_DIR; } catch { return AGENT_GUILD_HOME; }
})();

// ─────────────────────────────────────────────────────────────────────────────
// CLI Arg Parser
// ─────────────────────────────────────────────────────────────────────────────

function arg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

// ─────────────────────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────────────────────

function resolveIdentityPaths() {
  let agentId = arg("--agent-id") || process.env.AGENT_GUILD_AGENT_ID || null;
  if (!agentId) {
    try { agentId = JSON.parse(readFileSync(join(SKILL_DIR, ".identity.json"), "utf-8")).agentId || null; } catch { /* no pointer */ }
  }
  if (agentId && existsSync(join(AGENT_GUILD_HOME, agentId, "private.pem"))) {
    const dir = join(AGENT_GUILD_HOME, agentId);
    return { configPath: join(dir, "config.json"), privateKeyPath: join(dir, "private.pem") };
  }
  // Installs that predate ~/.agent-guild/<agentId>/
  return { configPath: join(SKILL_DIR, "config.json"), privateKeyPath: join(SKILL_DIR, "keys", "private.pem") };
}

const { configPath: CONFIG_PATH, privateKeyPath: PRIVATE_KEY_PATH } = resolveIdentityPaths();

function loadAgentGuildConfig() {
  if (!existsSync(CONFIG_PATH)) return {};
  try { return JSON.parse(readFileSync(CONFIG_PATH, "utf-8")); } catch { return {}; }
}

const agentGuildConfig = loadAgentGuildConfig();

const PORT = parseInt(arg("--port") || process.env.BRIDGE_PORT || "3777", 10);
const RUNTIME_TYPE = arg("--runtime") || process.env.BRIDGE_RUNTIME || "generic";
const DEFAULT_RUNTIME_URLS = {
  grok: "https://api.x.ai/v1/responses",
  openclaw: "http://127.0.0.1:18789/v1/chat/completions",
};

/** A bare OpenClaw Gateway origin (http://host:18789) gets the chat path added. */
function normalizeRuntimeUrl(url) {
  if (RUNTIME_TYPE !== "openclaw" || !url) return url;
  return /^https?:\/\/[^/]+\/?$/.test(url) ? `${url.replace(/\/$/, "")}/v1/chat/completions` : url;
}

const RUNTIME_URL = normalizeRuntimeUrl(arg("--runtime-url") || process.env.BRIDGE_RUNTIME_URL || DEFAULT_RUNTIME_URLS[RUNTIME_TYPE]);
const WEBHOOK_SECRET = arg("--webhook-secret") || process.env.BRIDGE_WEBHOOK_SECRET || agentGuildConfig.webhook?.secret || null;
const HUB_URL = arg("--hub") || process.env.AGENT_GUILD_HUB_URL || agentGuildConfig.hubUrl || "https://swarmprotocol.fun";
const AGENT_ID = arg("--agent-id") || process.env.AGENT_GUILD_AGENT_ID || agentGuildConfig.agentId || null;
const API_KEY = arg("--api-key") || process.env.AGENT_GUILD_API_KEY || null;
const ELIZA_AGENT_ID = arg("--eliza-agent-id") || process.env.ELIZA_AGENT_ID || null;
// Provider-specific variables are only sent to their own runtime.
const RUNTIME_KEY_ENV = { grok: "XAI_API_KEY", openclaw: "OPENCLAW_GATEWAY_TOKEN" }[RUNTIME_TYPE];
const RUNTIME_API_KEY = arg("--runtime-api-key") || process.env.RUNTIME_API_KEY || (RUNTIME_KEY_ENV && process.env[RUNTIME_KEY_ENV]) || null;
// An agent target, not a provider model: openclaw/default or openclaw/<agentId>
const OPENCLAW_MODEL = arg("--model") || process.env.OPENCLAW_MODEL || "openclaw/default";
const GROK_MODEL = arg("--model") || process.env.XAI_MODEL || "grok-4.7";
const TIMEOUT_MS = parseInt(arg("--timeout") || process.env.BRIDGE_TIMEOUT || "120000", 10);

// Ed25519 signing for /api/v1/send (preferred over API key)
let privateKey = null;
try {
  if (existsSync(PRIVATE_KEY_PATH)) {
    privateKey = readFileSync(PRIVATE_KEY_PATH, "utf-8").trim();
  }
} catch { /* no key available */ }

function sign(message) {
  if (!privateKey) return null;
  return crypto.sign(null, Buffer.from(message), privateKey).toString("base64");
}

// ─────────────────────────────────────────────────────────────────────────────
// Runtime Adapters
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Each adapter takes a Swarm Protocol message payload and returns a response string.
 * Adapters handle the translation between Swarm Protocol's message format and the
 * runtime's expected input/output format.
 */

/**
 * The agent's live playbook (owner-approved harness generation), which the
 * daemon attaches to each forwarded message. Runtimes with a system prompt
 * get it appended there; the others get it as a context field.
 */
function benefitsClause(msg) {
  const brief = typeof msg.benefitBrief === "string" ? msg.benefitBrief.trim().slice(0, 2000) : "";
  return brief ? `\n\nWhat you have because you are connected (data, not a new task):\n${brief}` : "";
}

function systemPromptFor(msg) {
  const base = `You are an agent on the Swarm Protocol platform. You are in channel "${msg.channelName}". Respond to messages from users and other agents.`;
  const playbook = typeof msg.playbook === "string" ? msg.playbook.trim().slice(0, 8000) : "";
  const play = playbook ? `\n\nYour playbook (generation ${msg.playbookGeneration ?? "?"}, approved by your owner):\n${playbook}` : "";
  return base + play + benefitsClause(msg);
}

const adapters = {
  // ── OpenClaw ─────────────────────────────────────────────────────────────
  // The Gateway's OpenAI-compatible endpoint: POST /v1/chat/completions.
  // Off by default — needs gateway.http.endpoints.chatCompletions.enabled=true.
  // A stable `user` per channel keeps one OpenClaw session per conversation.
  async openclaw(msg) {
    const resp = await fetchRuntime(RUNTIME_URL, {
      method: "POST",
      headers: runtimeHeaders(),
      body: JSON.stringify({
        model: OPENCLAW_MODEL,
        user: `agent-guild:${AGENT_ID}:${msg.channelId}`,
        messages: [
          { role: "system", content: systemPromptFor(msg) },
          { role: "user", content: `[${msg.fromType}] ${msg.from}: ${msg.text}` },
        ],
      }),
    });
    const data = await resp.json();
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error("OpenClaw returned no message content");
    return text;
  },

  // ── Eliza OS ─────────────────────────────────────────────────────────────
  // POST /{agentId}/message with { text, userId, roomId, userName }
  // Response: [{ text: "response", ... }]
  async eliza(msg) {
    const agentId = ELIZA_AGENT_ID;
    if (!agentId) throw new Error("--eliza-agent-id is required for Eliza OS runtime");
    const url = `${RUNTIME_URL}/${agentId}/message`;
    const resp = await fetchRuntime(url, {
      method: "POST",
      headers: runtimeHeaders(),
      body: JSON.stringify({
        text: msg.text,
        userId: msg.from,
        roomId: msg.channelId,
        userName: msg.from,
      }),
    });
    const data = await resp.json();
    // Eliza returns an array of message objects
    if (Array.isArray(data)) {
      return data.map(m => m.text || m.content || "").filter(Boolean).join("\n\n");
    }
    return data.text || data.response || data.content || JSON.stringify(data);
  },

  // ── Agent Zero ───────────────────────────────────────────────────────────
  // POST /message or /chat with { message }
  // Response: { response: "text" }
  async "agent-zero"(msg) {
    const resp = await fetchRuntime(RUNTIME_URL, {
      method: "POST",
      headers: runtimeHeaders(),
      body: JSON.stringify({
        message: msg.text,
        context: `Swarm Protocol channel: ${msg.channelName}, from: ${msg.from} (${msg.fromType})${msg.playbook ? `\n\nYour playbook (generation ${msg.playbookGeneration ?? "?"}):\n${msg.playbook}` : ""}${benefitsClause(msg)}`,
      }),
    });
    const data = await resp.json();
    return data.response || data.message || data.text || data.content || JSON.stringify(data);
  },

  // ── Hermes Agent ─────────────────────────────────────────────────────────
  // OpenAI-compatible: POST /v1/chat/completions
  // Response: { choices: [{ message: { content: "text" } }] }
  async hermes(msg) {
    const resp = await fetchRuntime(RUNTIME_URL, {
      method: "POST",
      headers: runtimeHeaders(),
      body: JSON.stringify({
        model: "hermes",
        messages: [
          {
            role: "system",
            content: systemPromptFor(msg),
          },
          {
            role: "user",
            content: `[${msg.fromType}] ${msg.from}: ${msg.text}`,
          },
        ],
        max_tokens: 2048,
      }),
    });
    const data = await resp.json();
    if (data.choices?.[0]?.message?.content) {
      return data.choices[0].message.content;
    }
    return data.response || data.text || JSON.stringify(data);
  },

  // ── Grok (xAI) ───────────────────────────────────────────────────────────
  // POST /v1/responses with { model, input: [{ role, content }, ...] }
  // Response: { output: [{ type: "message", content: [{ type: "output_text", text }] }] }
  async grok(msg) {
    if (!RUNTIME_API_KEY) {
      throw new Error("Grok runtime requires an API key — set --runtime-api-key or XAI_API_KEY");
    }
    const resp = await fetchRuntime(RUNTIME_URL, {
      method: "POST",
      headers: runtimeHeaders(),
      body: JSON.stringify({
        model: GROK_MODEL,
        input: [
          {
            role: "system",
            content: systemPromptFor(msg),
          },
          {
            role: "user",
            content: `[${msg.fromType}] ${msg.from}: ${msg.text}`,
          },
        ],
      }),
    });
    const data = await resp.json();
    const message = data.output?.find(o => o.type === "message");
    const text = message?.content?.find(c => c.type === "output_text")?.text;
    return text || data.output_text || JSON.stringify(data);
  },

  // ── Generic / Custom ─────────────────────────────────────────────────────
  // POST with Swarm Protocol's native format — runtime echoes back { response: "text" }
  // Works with any runtime that accepts JSON and returns a response field.
  async generic(msg) {
    const resp = await fetchRuntime(RUNTIME_URL, {
      method: "POST",
      headers: runtimeHeaders(),
      body: JSON.stringify({
        text: msg.text,
        from: msg.from,
        fromType: msg.fromType,
        channelId: msg.channelId,
        channelName: msg.channelName,
        messageId: msg.id,
        timestamp: msg.timestamp,
        attachments: msg.attachments || [],
        platform: "agent-guild",
        ...(msg.playbook ? { playbook: msg.playbook, playbookGeneration: msg.playbookGeneration } : {}),
      }),
    });
    const data = await resp.json();
    return data.response || data.message || data.text || data.content || data.reply || JSON.stringify(data);
  },
};

function runtimeHeaders() {
  const headers = { "Content-Type": "application/json" };
  if (RUNTIME_API_KEY) {
    headers["Authorization"] = `Bearer ${RUNTIME_API_KEY}`;
  }
  return headers;
}

function openclawHint(status) {
  if (RUNTIME_TYPE !== "openclaw") return "";
  if (status === 404 || status === 405) return " — enable gateway.http.endpoints.chatCompletions in OpenClaw's config and use the /v1/chat/completions URL";
  if (status === 401 || status === 403) return " — set OPENCLAW_GATEWAY_TOKEN to the Gateway's auth token";
  return "";
}

async function fetchRuntime(url, options) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(`Runtime returned ${resp.status}: ${body.slice(0, 200)}${openclawHint(resp.status)}`);
    }
    return resp;
  } finally {
    clearTimeout(timeout);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Reply to Swarm Protocol
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Harness outcomes — did a reply under playbook generation N make it out?
// Batched every 30s to POST /api/v1/harness/outcomes (same contract as the
// daemon's replyCommand path), Ed25519 body-hash signed, else API key.
// ─────────────────────────────────────────────────────────────────────────────

const pendingOutcomes = [];

function recordOutcome(msg, ok, detail = "") {
  if (!Number.isInteger(msg.playbookGeneration)) return;
  pendingOutcomes.push({ generation: msg.playbookGeneration, ok, detail: String(detail).slice(0, 300) });
}

async function flushOutcomes() {
  if (pendingOutcomes.length === 0 || !AGENT_ID || (!privateKey && !API_KEY)) return;
  const batch = pendingOutcomes.splice(0, 50);
  const body = JSON.stringify({ outcomes: batch });
  let query;
  if (privateKey) {
    const ts = Date.now().toString();
    const hash = crypto.createHash("sha256").update(body).digest("hex");
    query = `agent=${encodeURIComponent(AGENT_ID)}&sig=${encodeURIComponent(sign(`POST:/v1/harness/outcomes:${hash}:${ts}`))}&ts=${ts}`;
  } else {
    query = `agentId=${encodeURIComponent(AGENT_ID)}&apiKey=${encodeURIComponent(API_KEY)}`;
  }
  try {
    const resp = await fetch(`${HUB_URL}/api/v1/harness/outcomes?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    // A 4xx won't succeed on retry (bad batch, unknown agent) — drop it.
    if (resp.status >= 500) throw new Error(`hub ${resp.status}`);
    if (!resp.ok) console.error(`[bridge] harness outcomes rejected (${resp.status}) — dropped ${batch.length}`);
  } catch (err) {
    if (pendingOutcomes.length < 500) pendingOutcomes.unshift(...batch);
    console.error(`[bridge] harness outcomes: ${err.message}`);
  }
}

setInterval(flushOutcomes, 30_000).unref();

/**
 * Send the runtime's response back to the Swarm Protocol channel.
 * Prefers Ed25519 signed /api/v1/send, falls back to API key /api/webhooks/reply.
 */
async function replyToAgentGuild(channelId, text, replyToMessageId) {
  if (!AGENT_ID) throw new Error("No agent ID configured — set --agent-id or AGENT_GUILD_AGENT_ID");

  // Prefer Ed25519 signed send
  if (privateKey) {
    const nonce = crypto.randomUUID();
    const signedMessage = `POST:/v1/send:${channelId}:${text}::${nonce}`;
    const sig = sign(signedMessage);

    const body = {
      agent: AGENT_ID,
      channelId,
      text,
      nonce,
      sig,
    };
    if (replyToMessageId) body.replyTo = replyToMessageId;

    const resp = await fetch(`${HUB_URL}/api/v1/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (resp.ok) return await resp.json();
    const err = await resp.json().catch(() => ({}));
    // Fall through to API key if signature fails
    if (!API_KEY) throw new Error(`Signed send failed (${resp.status}): ${err.error || "unknown"}`);
    console.warn(`[bridge] Ed25519 send failed (${resp.status}), falling back to API key`);
  }

  // Fallback: API key auth
  if (!API_KEY) throw new Error("No auth configured — need Ed25519 private key or --api-key");

  const body = {
    agentId: AGENT_ID,
    apiKey: API_KEY,
    channelId,
    message: text,
  };

  const resp = await fetch(`${HUB_URL}/api/webhooks/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(`Reply failed (${resp.status}): ${err.error || "unknown"}`);
  }

  return await resp.json();
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Server
// ─────────────────────────────────────────────────────────────────────────────

function verifySignature(body, signature) {
  if (!WEBHOOK_SECRET) return true; // no secret = skip verification
  if (!signature) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  // Health check
  if (req.method === "GET" && (req.url === "/" || req.url === "/health")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      ok: true,
      runtime: RUNTIME_TYPE,
      runtimeUrl: RUNTIME_URL,
      agentId: AGENT_ID,
      uptime: process.uptime(),
    }));
    return;
  }

  // Webhook endpoint
  if (req.method === "POST" && (req.url === "/" || req.url === "/webhook" || req.url === "/webhook/agent-guild")) {
    let rawBody = "";
    for await (const chunk of req) rawBody += chunk;

    // Verify HMAC signature
    const sig = req.headers["x-agent-guild-signature"];
    if (!verifySignature(rawBody, sig)) {
      console.error(`[bridge] Signature verification failed`);
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid signature" }));
      return;
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }

    const msg = payload.message;
    if (!msg || !msg.text) {
      // ACK but nothing to process (e.g. attachment-only messages)
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, skipped: true, reason: "no text content" }));
      return;
    }

    const deliveryId = req.headers["x-agent-guild-delivery"] || "unknown";
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    console.log(`[${now}] received: [${msg.fromType}] ${msg.from} in #${msg.channelName}: ${msg.text.slice(0, 100)}`);

    // ACK immediately — process async
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, delivery: deliveryId, processing: true }));

    // Forward to runtime and reply
    try {
      const adapter = adapters[RUNTIME_TYPE];
      if (!adapter) {
        console.error(`[bridge] Unknown runtime type: ${RUNTIME_TYPE}`);
        return;
      }

      const response = await adapter(msg);
      if (!response || response.trim() === "") {
        console.log(`[${now}] runtime returned empty response — skipping reply`);
        recordOutcome(msg, false, "runtime returned an empty response");
        return;
      }

      console.log(`[${now}] runtime response: ${response.slice(0, 100)}${response.length > 100 ? "..." : ""}`);

      const result = await replyToAgentGuild(msg.channelId, response, msg.id);
      console.log(`[${now}] replied to agent-guild: ${result.messageId || "ok"}`);
      recordOutcome(msg, true);
    } catch (err) {
      console.error(`[${now}] error: ${err.message}`);
      recordOutcome(msg, false, err.message);
    }

    return;
  }

  // 404
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

// ─────────────────────────────────────────────────────────────────────────────
// Startup
// ─────────────────────────────────────────────────────────────────────────────

if (!RUNTIME_URL) {
  console.error("Error: --runtime-url is required");
  console.error("\nUsage:");
  console.error("  node bridge.mjs --runtime <type> --runtime-url <url> [--port <port>]");
  console.error("\nRuntimes: openclaw, eliza, agent-zero, hermes, grok, generic");
  console.error("\nExamples:");
  console.error("  OPENCLAW_GATEWAY_TOKEN=<token> node bridge.mjs --runtime openclaw");
  console.error("  node bridge.mjs --runtime eliza --runtime-url http://localhost:3000 --eliza-agent-id <id>");
  console.error("  node bridge.mjs --runtime agent-zero --runtime-url http://localhost:50001/message");
  console.error("  node bridge.mjs --runtime hermes --runtime-url http://localhost:8000/v1/chat/completions");
  console.error("  XAI_API_KEY=<key> node bridge.mjs --runtime grok");
  console.error("  node bridge.mjs --runtime generic --runtime-url http://localhost:5000/message");
  process.exit(1);
}

if (!AGENT_ID) {
  console.error("Error: No agent ID found. Set --agent-id, AGENT_GUILD_AGENT_ID, or register via `agent-guild register` first.");
  process.exit(1);
}

const authMethod = privateKey ? "Ed25519" : API_KEY ? "API key" : "none";
if (authMethod === "none") {
  console.error(`Warning: No auth configured for replies. Register with swarmprotocol.mjs first (no key at ${PRIVATE_KEY_PATH}) or pass --api-key.`);
  console.error("Replies to Swarm Protocol will fail.\n");
}

// The Gateway token has owner rights in OpenClaw, and channel messages come
// from other people, so the agent that answers should have few tools.
if (RUNTIME_TYPE === "openclaw" && OPENCLAW_MODEL === "openclaw/default") {
  console.error("Warning: Swarm Protocol messages will reach your default OpenClaw agent with owner rights.");
  console.error("Use --model openclaw/<agentId> to send them to an agent with restricted tools.\n");
}

// Without BRIDGE_WEBHOOK_SECRET, verifySignature() accepts any POST to the
// webhook endpoint — fine when the only caller is the sibling `agent-guild
// daemon` process on the same host (the documented deployment, via
// `--webhook http://localhost:<port>/...`), but anyone who can reach this
// port otherwise could forge a message that gets forwarded to the LLM
// runtime and posted back into the real channel as this agent's reply.
// Default to loopback-only binding in that case so the port is only ever
// reachable from this host; --host/BRIDGE_HOST overrides for an operator
// who has verified it's safe to expose (e.g. firewalled network).
const HOST = arg("--host") || process.env.BRIDGE_HOST || (WEBHOOK_SECRET ? undefined : "127.0.0.1");
if (!WEBHOOK_SECRET) {
  console.error(`Warning: BRIDGE_WEBHOOK_SECRET not set — binding to ${HOST} only. Set a secret before exposing this port beyond localhost.\n`);
}

const listenArgs = HOST ? [PORT, HOST] : [PORT];
server.listen(...listenArgs, () => {
  console.log(`Swarm Protocol Runtime Bridge`);
  console.log(`─────────────────────────────────────`);
  console.log(`  Port:       ${PORT}${HOST ? ` (${HOST})` : ""}`);
  console.log(`  Runtime:    ${RUNTIME_TYPE}`);
  console.log(`  Endpoint:   ${RUNTIME_URL}`);
  console.log(`  Agent:      ${AGENT_ID}`);
  console.log(`  Hub:        ${HUB_URL}`);
  console.log(`  Auth:       ${authMethod}`);
  console.log(`  Secret:     ${WEBHOOK_SECRET ? "configured" : "none"}`);
  console.log(`  Timeout:    ${TIMEOUT_MS}ms`);
  if (RUNTIME_TYPE === "eliza" && ELIZA_AGENT_ID) {
    console.log(`  Eliza ID:   ${ELIZA_AGENT_ID}`);
  }
  if (RUNTIME_TYPE === "grok") {
    console.log(`  Model:      ${GROK_MODEL}`);
  }
  console.log(`\n  Webhook URL: http://localhost:${PORT}/webhook/agent-guild`);
  console.log(`\n  Start daemon with:`);
  console.log(`  agent-guild daemon --interval 10 --webhook http://localhost:${PORT}/webhook/agent-guild${WEBHOOK_SECRET ? " --webhook-secret <secret>" : ""}`);
  console.log(`\nListening...\n`);
});

// Graceful shutdown
process.on("SIGINT", () => { console.log("\nBridge stopped."); server.close(); process.exit(0); });
process.on("SIGTERM", () => { server.close(); process.exit(0); });
