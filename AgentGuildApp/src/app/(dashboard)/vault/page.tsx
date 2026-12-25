/**
 * Vault — org secrets that agents can *use* but never *see*.
 *
 * Secrets are write-only from here (no reveal). A binding says which agents
 * may call which API with which secret; agents call it with
 * `agent-guild call <binding> …` or the guild_call MCP tool, and the hub
 * injects the credential server-side. Every call lands in the hash-chained
 * audit log below. Writes are org-owner only (enforced by /api/vault/*).
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KeyRound, Link2, ScrollText, ShieldCheck, ShieldAlert, Plus, RotateCw, Trash2, Ban, Undo2, Loader2, Ticket, CalendarClock, Webhook, Server, ShieldHalf, Wallet as WalletIcon } from "lucide-react";
import { useOrg } from "@/contexts/OrgContext";
import { useWalletAccount } from "@/lib/wallet";
import { canonicalizeWalletAddress } from "@/lib/wallet-address";
import { getAgentsByOrg, type Agent } from "@/lib/firestore";

interface SecretRow {
  id: string;
  name: string;
  description: string;
  maskedPreview: string;
  kekProvider: "gcp-kms" | "local";
  createdAt: number | null;
  rotatedAt: number | null;
  lastUsedAt: number | null;
  useCount: number;
  rotation: {
    intervalDays: number;
    mode: "remind" | "webhook";
    webhookUrl: string | null;
    nextAt: number | null;
    overdue: boolean;
    lastError: string | null;
  } | null;
}

interface BindingRow {
  id: string;
  name: string;
  description: string;
  secretId: string;
  baseUrl: string;
  auth: { style: "bearer" | "header" | "query" | "basic"; header?: string; prefix?: string; param?: string; username?: string };
  allowedMethods: string[];
  allowedPaths: string[];
  agentIds: string[];
  maxCallsPerHour: number;
  revoked: boolean;
}

interface RuntimeRow {
  computerId: string;
  agentId: string;
  scopes: string[];
  bindings: string[] | null;
  enrolled: boolean;
  enrolledAt: number | null;
  lastTokenAt: number | null;
  revoked: boolean;
}

interface ComputerRow {
  id: string;
  name: string;
  status: string;
  provider: string;
}

interface ShroudSettings {
  enabled: boolean;
  providerSecrets: { anthropic?: string; openai?: string };
  allowedModels: string[];
  maxTokensPerRequest: number;
  dailyTokenBudgetPerAgent: number;
  blockedDomains: string[];
  injectionAction: "block" | "flag";
  injectionThreshold: number;
  piiRedaction: string[];
  dailySpendCapUsdPerAgent: number;
  dailySpendCapUsdOrg: number;
  loopGuardPerMinute: number;
  loopGuardRepeats: number;
  modelPrices: Record<string, { input: number; output: number }>;
}

interface ShroudHaltRow {
  agentId: string;
  reason: string;
  by: string;
  at: number;
}

const PII_OPTIONS: [string, string][] = [
  ["email", "Emails"], ["phone", "Phone numbers"], ["ssn", "US SSNs"], ["card", "Card numbers"], ["iban", "IBANs"], ["ip", "IP addresses"],
];

interface ShroudEventRow {
  id: string;
  at: number;
  agentId: string;
  provider: string;
  model: string;
  stream: boolean;
  score: number;
  signals: string[];
  redactions: string[];
  responseSignals: string[];
  blocked: boolean;
  status: number;
  inputTokens: number;
  outputTokens: number;
  microUsd?: number;
  pii?: string[];
  killSwitch?: string;
}

interface WalletPolicy {
  enabled: boolean;
  networks: string[];
  allowMainnet: boolean;
  limits: { native?: { maxPerTx: string; maxPerDay: string }; usdc?: { maxPerTx: string; maxPerDay: string } };
  recipientAllowlist: string[];
  contractAllowlist: string[];
}

interface WalletRow {
  id: string;
  agentId: string;
  chain: "solana" | "evm";
  publicKey: string;
  label: string | null;
  policy: WalletPolicy;
}

interface IntentRow {
  id: string;
  agentId: string;
  walletId: string;
  request: Record<string, string>;
  status: string;
  error: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  createdAt: number | null;
}

interface NetworkRow { key: string; name: string; evm: boolean; testnet: boolean }

interface AuditRow {
  seq: number;
  at: number;
  action: string;
  actorType: "user" | "agent";
  actorId: string;
  target: string;
  detail: Record<string, string | number | boolean | null> | null;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];
const fmtTime = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "—");
const shortAddr = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

export default function VaultPage() {
  const { currentOrg } = useOrg();
  const account = useWalletAccount();
  const orgId = currentOrg?.id;
  const isOwner = Boolean(
    currentOrg?.ownerAddress && account?.address &&
    canonicalizeWalletAddress(currentOrg.ownerAddress) === canonicalizeWalletAddress(account.address),
  );

  const [secrets, setSecrets] = useState<SecretRow[]>([]);
  const [provider, setProvider] = useState<{ provider: string; configured: boolean } | null>(null);
  const [bindings, setBindings] = useState<BindingRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [chain, setChain] = useState<{ intact: boolean; brokenAt: number | null } | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [rotating, setRotating] = useState<SecretRow | null>(null);
  const [showBinding, setShowBinding] = useState(false);
  const [scheduling, setScheduling] = useState<SecretRow | null>(null);
  const [runtimes, setRuntimes] = useState<RuntimeRow[]>([]);
  const [computers, setComputers] = useState<ComputerRow[]>([]);
  const [showRuntime, setShowRuntime] = useState(false);

  const load = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    setError(null);
    try {
      const [s, b, a, r] = await Promise.all([
        api<{ secrets: SecretRow[]; provider: { provider: string; configured: boolean } }>(`/api/vault/secrets?orgId=${orgId}`),
        api<{ bindings: BindingRow[] }>(`/api/vault/bindings?orgId=${orgId}`),
        api<{ entries: AuditRow[]; chain: { intact: boolean; brokenAt: number | null } }>(`/api/vault/audit?orgId=${orgId}&limit=100`),
        api<{ runtimes: RuntimeRow[] }>(`/api/vault/runtimes?orgId=${orgId}`),
      ]);
      setRuntimes(r.runtimes);
      setSecrets(s.secrets);
      setProvider(s.provider);
      setBindings(b.bindings);
      setAudit(a.entries);
      setChain(a.chain);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!orgId) return;
    getAgentsByOrg(orgId).then(setAgents).catch(() => setAgents([]));
    api<{ computers: ComputerRow[] }>(`/api/compute/computers?orgId=${orgId}`).then((d) => setComputers(d.computers || [])).catch(() => setComputers([]));
  }, [orgId]);

  const agentName = (id: string) => (id === "*" ? "All agents" : agents.find((a) => a.id === id)?.name || id);
  const secretName = (id: string) => secrets.find((s) => s.id === id)?.name || "missing secret";

  /** Runs a mutation and reloads. Returns the error message (or null) so dialogs can stay open on failure. */
  const run = async (fn: () => Promise<unknown>, { inline = false } = {}): Promise<string | null> => {
    setError(null);
    try {
      await fn();
      await load();
      return null;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!inline) setError(message);
      return message;
    }
  };

  if (!orgId) {
    return <div className="container mx-auto p-6 text-sm text-muted-foreground">Select an organization to manage its vault.</div>;
  }

  return (
    <div className="container mx-auto p-6 space-y-6">
      <div className="space-y-1">
        <h1 className="text-3xl font-bold flex items-center gap-2">
          <KeyRound className="h-7 w-7" />Vault
        </h1>
        <p className="text-sm text-muted-foreground max-w-3xl">
          Store API keys once. Agents call those APIs through <span className="font-medium text-foreground">bindings</span>: Swarm Protocol
          adds the key on the server, so it never shows up in an agent&apos;s prompt, logs or memory. Revoke a binding to cut access instantly
          without rotating the key.
        </p>
      </div>

      {provider && !provider.configured && (
        <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/5 p-3 text-sm">
          <ShieldAlert className="h-4 w-4 mt-0.5 text-red-500 shrink-0" />
          <span>The vault isn&apos;t configured on this server. Set <code>VAULT_KMS_KEY</code> (Cloud KMS key) or <code>VAULT_MASTER_KEY</code> before adding secrets.</span>
        </div>
      )}
      {provider?.configured && (
        <p className="text-xs text-muted-foreground flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5" />
          {provider.provider === "gcp-kms"
            ? "Each secret has its own data key, wrapped by Google Cloud KMS."
            : "Each secret has its own data key, wrapped by the server's master key."}
        </p>
      )}
      {!isOwner && (
        <p className="text-xs text-muted-foreground">You can view the vault. Only the organization owner can add, change or revoke secrets and bindings.</p>
      )}
      {error && <div className="rounded-md border border-red-500/30 bg-red-500/5 p-3 text-sm text-red-500">{error}</div>}

      <Tabs defaultValue="bindings">
        <TabsList>
          <TabsTrigger value="bindings"><Link2 className="h-4 w-4 mr-1.5" />Bindings ({bindings.length})</TabsTrigger>
          <TabsTrigger value="secrets"><KeyRound className="h-4 w-4 mr-1.5" />Secrets ({secrets.length})</TabsTrigger>
          <TabsTrigger value="runtimes"><Server className="h-4 w-4 mr-1.5" />Runtimes ({runtimes.filter((r) => !r.revoked).length})</TabsTrigger>
          <TabsTrigger value="shroud"><ShieldHalf className="h-4 w-4 mr-1.5" />LLM proxy</TabsTrigger>
          <TabsTrigger value="wallets"><WalletIcon className="h-4 w-4 mr-1.5" />Wallets</TabsTrigger>
          <TabsTrigger value="tokens"><Ticket className="h-4 w-4 mr-1.5" />Agent tokens</TabsTrigger>
          <TabsTrigger value="audit"><ScrollText className="h-4 w-4 mr-1.5" />Audit log</TabsTrigger>
        </TabsList>

        {/* ── Bindings ─────────────────────────────────────────── */}
        <TabsContent value="bindings" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground">
              Agents use these with <code className="text-xs">agent-guild call &lt;binding&gt; GET /path</code> or the <code className="text-xs">guild_call</code> MCP tool.
            </p>
            {isOwner && (
              <Button size="sm" onClick={() => setShowBinding(true)} disabled={!secrets.length} title={secrets.length ? undefined : "Add a secret first"}>
                <Plus className="h-4 w-4 mr-1" />New binding
              </Button>
            )}
          </div>
          {loading ? <Loading /> : bindings.length === 0 ? (
            <Empty text={secrets.length ? "No bindings yet. Create one to let agents use a secret." : "Add a secret first, then bind it to an API."} />
          ) : (
            <div className="grid gap-3">
              {bindings.map((b) => (
                <Card key={b.id} className={b.revoked ? "opacity-60" : undefined}>
                  <CardContent className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold">{b.name}</span>
                          {b.revoked ? <Badge variant="destructive">Revoked</Badge> : <Badge variant="secondary">Active</Badge>}
                        </div>
                        <p className="text-xs text-muted-foreground font-mono break-all">{b.baseUrl}</p>
                        {b.description && <p className="text-sm mt-1">{b.description}</p>}
                      </div>
                      {isOwner && (
                        <div className="flex gap-1 shrink-0">
                          <Button size="sm" variant="outline" onClick={() => run(() => api(`/api/vault/bindings/${b.id}`, { method: "PATCH", body: JSON.stringify({ orgId, revoked: !b.revoked }) }))}>
                            {b.revoked ? <><Undo2 className="h-3.5 w-3.5 mr-1" />Restore</> : <><Ban className="h-3.5 w-3.5 mr-1" />Revoke</>}
                          </Button>
                          <Button size="sm" variant="ghost" aria-label={`Delete ${b.name}`} onClick={() => {
                            if (confirm(`Delete binding "${b.name}"? Agents using it will start getting errors.`)) {
                              run(() => api(`/api/vault/bindings/${b.id}?orgId=${orgId}`, { method: "DELETE" }));
                            }
                          }}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                      <span>Secret: <span className="font-mono text-foreground">{secretName(b.secretId)}</span></span>
                      <span>Auth: {authLabel(b.auth)}</span>
                      <span>Methods: {b.allowedMethods.join(", ")}</span>
                      <span>Paths: <span className="font-mono">{b.allowedPaths.join(", ")}</span></span>
                      <span>Agents: {b.agentIds.map(agentName).join(", ")}</span>
                      <span>Limit: {b.maxCallsPerHour ? `${b.maxCallsPerHour}/hour` : "none"}</span>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        {/* ── Secrets ──────────────────────────────────────────── */}
        <TabsContent value="secrets" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground">Values are write-only. Nobody can read a secret back from here, the API, or an agent.</p>
            {isOwner && <Button size="sm" onClick={() => setShowSecret(true)} disabled={provider?.configured === false}><Plus className="h-4 w-4 mr-1" />Add secret</Button>}
          </div>
          {loading ? <Loading /> : secrets.length === 0 ? <Empty text="No secrets yet." /> : (
            <Card>
              <CardContent className="p-0">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground border-b">
                    <tr>
                      <th className="text-left font-medium p-3">Name</th>
                      <th className="text-left font-medium p-3">Value</th>
                      <th className="text-left font-medium p-3 hidden md:table-cell">Uses</th>
                      <th className="text-left font-medium p-3 hidden md:table-cell">Last used</th>
                      <th className="text-left font-medium p-3 hidden lg:table-cell">Rotated</th>
                      <th className="text-left font-medium p-3">Rotation</th>
                      <th className="p-3" />
                    </tr>
                  </thead>
                  <tbody>
                    {secrets.map((s) => (
                      <tr key={s.id} className="border-b last:border-0">
                        <td className="p-3">
                          <div className="font-mono font-medium">{s.name}</div>
                          {s.description && <div className="text-xs text-muted-foreground">{s.description}</div>}
                        </td>
                        <td className="p-3 font-mono text-xs text-muted-foreground">{s.maskedPreview}</td>
                        <td className="p-3 hidden md:table-cell tabular-nums">{s.useCount}</td>
                        <td className="p-3 hidden md:table-cell text-xs">{fmtTime(s.lastUsedAt)}</td>
                        <td className="p-3 hidden lg:table-cell text-xs">{fmtTime(s.rotatedAt)}</td>
                        <td className="p-3 text-xs">
                          {!s.rotation ? <span className="text-muted-foreground">Off</span> : (
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-1">
                                {s.rotation.mode === "webhook" ? <Webhook className="h-3 w-3" /> : <CalendarClock className="h-3 w-3" />}
                                Every {s.rotation.intervalDays}d
                                {s.rotation.overdue && <Badge variant="destructive" className="ml-1 text-[10px]">Overdue</Badge>}
                              </div>
                              {s.rotation.lastError
                                ? <div className="text-red-500" title={s.rotation.lastError}>Last attempt failed</div>
                                : <div className="text-muted-foreground">Next {fmtTime(s.rotation.nextAt)}</div>}
                            </div>
                          )}
                        </td>
                        <td className="p-3">
                          {isOwner && (
                            <div className="flex justify-end gap-1">
                              <Button size="sm" variant="outline" onClick={() => setRotating(s)}><RotateCw className="h-3.5 w-3.5 mr-1" />Rotate</Button>
                              {s.rotation?.mode === "webhook" && (
                                <Button size="sm" variant="outline" title="Call the rotation webhook now" onClick={() => run(() => api(`/api/vault/secrets/${s.id}/rotate-now`, { method: "POST", body: JSON.stringify({ orgId }) }))}>
                                  <Webhook className="h-3.5 w-3.5 mr-1" />Rotate now
                                </Button>
                              )}
                              <Button size="sm" variant="ghost" aria-label={`Rotation schedule for ${s.name}`} title="Rotation schedule" onClick={() => setScheduling(s)}>
                                <CalendarClock className="h-3.5 w-3.5" />
                              </Button>
                              <Button size="sm" variant="ghost" aria-label={`Delete ${s.name}`} onClick={() => {
                                if (confirm(`Delete secret ${s.name}? This can't be undone.`)) {
                                  run(() => api(`/api/vault/secrets/${s.id}?orgId=${orgId}`, { method: "DELETE" }));
                                }
                              }}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── Runtimes ─────────────────────────────────────────── */}
        <TabsContent value="runtimes" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground max-w-3xl">
              Give a compute machine vault access as one of your agents. The machine gets a revocable credential that it swaps for 1-hour
              tokens; no raw keys or private keys are copied onto it. On the machine, <code className="text-xs">agent-guild call &lt;binding&gt; GET /path</code> just works.
            </p>
            {isOwner && <Button size="sm" onClick={() => setShowRuntime(true)} disabled={!computers.length || !agents.length}><Plus className="h-4 w-4 mr-1" />Connect machine</Button>}
          </div>
          {loading ? <Loading /> : runtimes.length === 0 ? <Empty text={computers.length ? "No machines connected yet." : "This organization has no compute machines yet."} /> : (
            <Card>
              <CardContent className="p-0">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground border-b">
                    <tr>
                      <th className="text-left font-medium p-3">Machine</th>
                      <th className="text-left font-medium p-3">Acts as</th>
                      <th className="text-left font-medium p-3 hidden md:table-cell">Access</th>
                      <th className="text-left font-medium p-3">Status</th>
                      <th className="p-3" />
                    </tr>
                  </thead>
                  <tbody>
                    {runtimes.map((r) => (
                      <tr key={r.computerId} className={`border-b last:border-0 ${r.revoked ? "opacity-60" : ""}`}>
                        <td className="p-3">{computers.find((c) => c.id === r.computerId)?.name || <span className="font-mono text-xs">{r.computerId}</span>}</td>
                        <td className="p-3">{agentName(r.agentId)}</td>
                        <td className="p-3 hidden md:table-cell text-xs text-muted-foreground">{r.scopes.join(", ")}{r.bindings ? ` · ${r.bindings.join(", ")}` : " · all bindings"}</td>
                        <td className="p-3 text-xs">
                          {r.revoked ? <Badge variant="destructive">Revoked</Badge>
                            : r.enrolled ? <span>Connected{r.lastTokenAt ? ` · last token ${fmtTime(r.lastTokenAt)}` : ""}</span>
                            : <span className="text-amber-500">Waiting for install</span>}
                        </td>
                        <td className="p-3 text-right">
                          {isOwner && !r.revoked && (
                            <Button size="sm" variant="outline" onClick={() => {
                              if (confirm("Disconnect this machine from the vault?")) {
                                run(() => api(`/api/vault/runtimes/revoke`, { method: "POST", body: JSON.stringify({ orgId, computerId: r.computerId }) }));
                              }
                            }}>
                              <Ban className="h-3.5 w-3.5 mr-1" />Disconnect
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── LLM proxy (Shroud) ───────────────────────────────── */}
        <TabsContent value="shroud" className="space-y-4">
          <ShroudPanel orgId={orgId} isOwner={isOwner} secrets={secrets} agentName={agentName} agents={agents} />
        </TabsContent>

        {/* ── Wallets / intents ─────────────────────────────────── */}
        <TabsContent value="wallets" className="space-y-4">
          <WalletsPanel orgId={orgId} isOwner={isOwner} agentName={agentName} />
        </TabsContent>

        {/* ── Agent tokens ─────────────────────────────────────── */}
        <TabsContent value="tokens" className="space-y-4">
          <p className="text-sm text-muted-foreground max-w-3xl">
            Agents can mint short-lived tokens (<code className="text-xs">agent-guild token --ttl 15m</code>) to hand to a runtime or sidecar
            instead of their private key. Tokens expire on their own (24 hours at most). Revoking cuts off every token an agent has issued so far;
            its key keeps working.
          </p>
          {agents.length === 0 ? <Empty text="No agents in this organization yet." /> : (
            <Card>
              <CardContent className="p-0">
                <table className="w-full text-sm">
                  <tbody>
                    {agents.map((a) => (
                      <tr key={a.id} className="border-b last:border-0">
                        <td className="p-3 font-medium">{a.name}</td>
                        <td className="p-3 text-xs text-muted-foreground font-mono hidden md:table-cell">{a.id}</td>
                        <td className="p-3 text-right">
                          {isOwner && (
                            <Button size="sm" variant="outline" onClick={() => {
                              if (confirm(`Revoke every token issued to ${a.name}?`)) {
                                run(() => api(`/api/vault/tokens/revoke`, { method: "POST", body: JSON.stringify({ orgId, agentId: a.id }) }));
                              }
                            }}>
                              <Ban className="h-3.5 w-3.5 mr-1" />Revoke tokens
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── Audit ────────────────────────────────────────────── */}
        <TabsContent value="audit" className="space-y-4">
          {chain && (
            <p className={`text-sm flex items-center gap-1.5 ${chain.intact ? "text-muted-foreground" : "text-red-500"}`}>
              {chain.intact ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
              {chain.intact
                ? "Hash chain intact for the entries shown. Each entry includes the hash of the one before it, so an edited or deleted entry would show up here."
                : `Hash chain broken at entry #${chain.brokenAt}. An audit entry was changed or removed.`}
            </p>
          )}
          {loading ? <Loading /> : audit.length === 0 ? <Empty text="Nothing recorded yet." /> : (
            <Card>
              <CardContent className="p-0">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground border-b">
                    <tr>
                      <th className="text-left font-medium p-3 w-12">#</th>
                      <th className="text-left font-medium p-3">When</th>
                      <th className="text-left font-medium p-3">Who</th>
                      <th className="text-left font-medium p-3">What</th>
                      <th className="text-left font-medium p-3 hidden md:table-cell">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.map((e) => (
                      <tr key={e.seq} className="border-b last:border-0 align-top">
                        <td className="p-3 tabular-nums text-muted-foreground">{e.seq}</td>
                        <td className="p-3 text-xs whitespace-nowrap">{fmtTime(e.at)}</td>
                        <td className="p-3 text-xs">{e.actorType === "agent" ? `🤖 ${agentName(e.actorId)}` : shortAddr(e.actorId)}</td>
                        <td className="p-3">
                          <Badge variant={e.action === "binding.denied" ? "destructive" : "outline"} className="font-mono text-[10px]">{e.action}</Badge>
                          <span className="ml-2 font-mono text-xs">{e.target}</span>
                        </td>
                        <td className="p-3 hidden md:table-cell text-xs text-muted-foreground font-mono break-all">
                          {e.detail ? Object.entries(e.detail).map(([k, v]) => `${k}=${v}`).join("  ") : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>

      <SecretDialog
        open={showSecret || Boolean(rotating)}
        rotating={rotating}
        onClose={() => { setShowSecret(false); setRotating(null); }}
        onSubmit={(name, value, description) => run(() => rotating
          ? api(`/api/vault/secrets/${rotating.id}`, { method: "PUT", body: JSON.stringify({ orgId, value }) })
          : api(`/api/vault/secrets`, { method: "POST", body: JSON.stringify({ orgId, name, value, description }) }), { inline: true })}
      />
      <RuntimeDialog
        open={showRuntime}
        onClose={() => setShowRuntime(false)}
        computers={computers}
        agents={agents}
        bindings={bindings}
        onConnect={async (payload) => {
          let result: { pushed: boolean; pushError: string | null; installCommand: string } | null = null;
          const err = await run(async () => {
            result = await api(`/api/vault/runtimes`, { method: "POST", body: JSON.stringify({ orgId, ...payload }) });
          }, { inline: true });
          return { error: err, result };
        }}
      />
      <RotationDialog
        secret={scheduling}
        onClose={() => setScheduling(null)}
        onSave={async (policy) => {
          let signingSecret: string | null = null;
          const err = await run(async () => {
            const res = policy
              ? await api<{ signingSecret: string | null }>(`/api/vault/secrets/${scheduling!.id}/rotation`, { method: "PUT", body: JSON.stringify({ orgId, ...policy }) })
              : await api<{ signingSecret: null }>(`/api/vault/secrets/${scheduling!.id}/rotation?orgId=${orgId}`, { method: "DELETE" });
            signingSecret = res.signingSecret ?? null;
          }, { inline: true });
          return { error: err, signingSecret };
        }}
      />
      <BindingDialog
        open={showBinding}
        onClose={() => setShowBinding(false)}
        secrets={secrets}
        agents={agents}
        onSubmit={(payload) => run(() => api(`/api/vault/bindings`, { method: "POST", body: JSON.stringify({ orgId, ...payload }) }), { inline: true })}
      />
    </div>
  );
}

function authLabel(auth: BindingRow["auth"]) {
  switch (auth.style) {
    case "bearer": return "Bearer token";
    case "header": return `${auth.header} header`;
    case "query": return `?${auth.param}=`;
    case "basic": return `Basic (${auth.username})`;
  }
}

function Loading() {
  return <div className="flex items-center gap-2 text-sm text-muted-foreground py-6"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>;
}

function Empty({ text }: { text: string }) {
  return <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">{text}</CardContent></Card>;
}

function SecretDialog({ open, rotating, onClose, onSubmit }: {
  open: boolean;
  rotating: SecretRow | null;
  onClose: () => void;
  onSubmit: (name: string, value: string, description: string) => Promise<string | null>;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setName(""); setValue(""); setDescription(""); setError(null); }
  }, [open]);

  const submit = async () => {
    setBusy(true);
    const err = await onSubmit(name.trim(), value, description.trim());
    setBusy(false);
    setError(err);
    if (!err) { setValue(""); onClose(); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{rotating ? `Rotate ${rotating.name}` : "Add secret"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {!rotating && (
            <>
              <div className="space-y-1">
                <Label htmlFor="secret-name">Name</Label>
                <Input id="secret-name" placeholder="STRIPE_API_KEY" value={name} onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="secret-desc">Description (optional)</Label>
                <Input id="secret-desc" placeholder="Read-only restricted key" value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
            </>
          )}
          <div className="space-y-1">
            <Label htmlFor="secret-value">{rotating ? "New value" : "Value"}</Label>
            <Input id="secret-value" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              Encrypted before it&apos;s stored. You won&apos;t be able to view it again{rotating ? "; bindings switch to the new value straight away" : ""}.
            </p>
          </div>
          {error && <p className="text-sm text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} disabled={busy || !value || (!rotating && name.length < 2)}>
              {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}{rotating ? "Rotate" : "Save secret"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function WalletsPanel({ orgId, isOwner, agentName }: { orgId: string; isOwner: boolean; agentName: (id: string) => string }) {
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [intents, setIntents] = useState<IntentRow[]>([]);
  const [networks, setNetworks] = useState<NetworkRow[]>([]);
  const [mainnetAllowed, setMainnetAllowed] = useState(false);
  const [editing, setEditing] = useState<WalletRow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<{ wallets: WalletRow[]; intents: IntentRow[]; networks: NetworkRow[]; mainnetAllowed: boolean }>(`/api/vault/intents?orgId=${orgId}`);
      setWallets(d.wallets);
      setIntents(d.intents);
      setNetworks(d.networks);
      setMainnetAllowed(d.mainnetAllowed);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }, [orgId]);
  useEffect(() => { load(); }, [load]);

  if (!loaded) return <Loading />;
  const summary = (r: Record<string, string>) => (r.type === "evm_call" ? `call ${shortAddr(r.to || "")}` : `${r.amount ?? "?"} ${r.asset === "usdc" ? "USDC" : "native"} → ${shortAddr(r.to || "")}`);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground max-w-3xl">
        Agents ask Swarm Protocol to send funds (<code className="text-xs">agent-guild intent transfer …</code>) instead of holding keys. Each request is
        checked against the wallet&apos;s policy, simulated, and only then signed. Signing is off until you set a policy.
        {!mainnetAllowed && " Mainnet signing is disabled on this server; only testnets can be enabled."}
      </p>
      {error && <p className="text-sm text-red-500">{error}</p>}

      {wallets.length === 0 ? <Empty text="No custodial agent wallets yet. Create one from an agent's page." /> : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground border-b">
                <tr>
                  <th className="text-left font-medium p-3">Wallet</th>
                  <th className="text-left font-medium p-3">Agent</th>
                  <th className="text-left font-medium p-3">Signing</th>
                  <th className="p-3" />
                </tr>
              </thead>
              <tbody>
                {wallets.map((w) => (
                  <tr key={w.id} className="border-b last:border-0">
                    <td className="p-3">
                      <div className="font-mono text-xs">{shortAddr(w.publicKey)}</div>
                      <div className="text-[11px] text-muted-foreground">{w.chain}{w.label ? ` · ${w.label}` : ""} · id {w.id}</div>
                    </td>
                    <td className="p-3 text-xs">{agentName(w.agentId)}</td>
                    <td className="p-3 text-xs">
                      {w.policy.enabled ? (
                        <div>
                          <Badge variant="secondary">On</Badge> <span className="text-muted-foreground">{w.policy.networks.join(", ")}</span>
                          <div className="text-muted-foreground mt-0.5">
                            {Object.entries(w.policy.limits).map(([asset, l]) => `${asset}: ${l!.maxPerTx}/tx, ${l!.maxPerDay}/day`).join(" · ") || "no assets allowed"}
                          </div>
                        </div>
                      ) : <span className="text-muted-foreground">Off</span>}
                    </td>
                    <td className="p-3 text-right">{isOwner && <Button size="sm" variant="outline" onClick={() => setEditing(w)}>Policy</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {intents.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground border-b">
                <tr>
                  <th className="text-left font-medium p-3">When</th>
                  <th className="text-left font-medium p-3">Agent</th>
                  <th className="text-left font-medium p-3">Intent</th>
                  <th className="text-left font-medium p-3">Result</th>
                </tr>
              </thead>
              <tbody>
                {intents.map((i) => (
                  <tr key={i.id} className="border-b last:border-0 align-top">
                    <td className="p-3 text-xs whitespace-nowrap">{fmtTime(i.createdAt)}</td>
                    <td className="p-3 text-xs">{agentName(i.agentId)}</td>
                    <td className="p-3 text-xs"><span className="text-muted-foreground">{i.request.network}</span> {summary(i.request)}</td>
                    <td className="p-3 text-xs">
                      <Badge variant={["rejected", "failed", "simulation_failed", "reverted"].includes(i.status) ? "destructive" : "outline"}>{i.status}</Badge>
                      {i.explorerUrl && <a href={i.explorerUrl} target="_blank" rel="noopener noreferrer" className="ml-2 underline">tx</a>}
                      {i.error && <div className="text-muted-foreground mt-0.5 break-all">{i.error}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <PolicyDialog wallet={editing} networks={networks} mainnetAllowed={mainnetAllowed} onClose={() => setEditing(null)}
        onSave={async (policy) => {
          try {
            await api(`/api/vault/intents/policy`, { method: "PUT", body: JSON.stringify({ orgId, walletId: editing!.id, ...policy }) });
            await load();
            return null;
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
        }} />
    </div>
  );
}

function PolicyDialog({ wallet, networks, mainnetAllowed, onClose, onSave }: {
  wallet: WalletRow | null;
  networks: NetworkRow[];
  mainnetAllowed: boolean;
  onClose: () => void;
  onSave: (p: Record<string, unknown>) => Promise<string | null>;
}) {
  const [p, setP] = useState<WalletPolicy | null>(null);
  const [recipients, setRecipients] = useState("");
  const [contracts, setContracts] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!wallet) return;
    setP(JSON.parse(JSON.stringify(wallet.policy)));
    setRecipients(wallet.policy.recipientAllowlist.join("\n"));
    setContracts(wallet.policy.contractAllowlist.join("\n"));
    setError(null);
  }, [wallet]);

  if (!wallet || !p) return null;
  const usable = networks.filter((n) => (wallet.chain === "evm" ? n.evm : !n.evm));
  const limit = (asset: "native" | "usdc", field: "maxPerTx" | "maxPerDay", v: string) =>
    setP({ ...p, limits: { ...p.limits, [asset]: { maxPerTx: p.limits[asset]?.maxPerTx ?? "0", maxPerDay: p.limits[asset]?.maxPerDay ?? "0", [field]: v } } });
  const clearAsset = (asset: "native" | "usdc") => {
    const next = { ...p.limits };
    delete next[asset];
    setP({ ...p, limits: next });
  };

  const save = async () => {
    setBusy(true);
    const err = await onSave({ ...p, recipientAllowlist: recipients, contractAllowlist: contracts });
    setBusy(false);
    setError(err);
    if (!err) onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Signing policy · {shortAddr(wallet.publicKey)}</DialogTitle></DialogHeader>
        <div className="space-y-4 text-sm">
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" checked={p.enabled} onChange={(e) => setP({ ...p, enabled: e.target.checked })} />Allow this agent to request signatures
          </label>
          <div className="space-y-1">
            <Label>Networks</Label>
            <div className="flex flex-wrap gap-2">
              {usable.map((n) => (
                <button key={n.key} type="button" disabled={!n.testnet && !(mainnetAllowed && p.allowMainnet)}
                  onClick={() => setP({ ...p, networks: p.networks.includes(n.key) ? p.networks.filter((x) => x !== n.key) : [...p.networks, n.key] })}
                  className={`px-2.5 py-1 rounded border text-xs disabled:opacity-40 ${p.networks.includes(n.key) ? "border-primary bg-primary/10" : "border-border text-muted-foreground"}`}>
                  {n.name}{n.testnet ? "" : " (mainnet)"}
                </button>
              ))}
            </div>
            {mainnetAllowed && (
              <label className="flex items-center gap-2 text-xs pt-1">
                <input type="checkbox" checked={p.allowMainnet} onChange={(e) => setP({ ...p, allowMainnet: e.target.checked })} />Allow mainnet networks for this wallet (real funds)
              </label>
            )}
          </div>
          {(["native", "usdc"] as const).map((asset) => (
            <div key={asset} className="space-y-1">
              <div className="flex items-center justify-between">
                <Label>{asset === "native" ? "Native token (SOL / ETH)" : "USDC"}</Label>
                {p.limits[asset]
                  ? <button type="button" className="text-xs text-muted-foreground underline" onClick={() => clearAsset(asset)}>Don&apos;t allow</button>
                  : <button type="button" className="text-xs underline" onClick={() => limit(asset, "maxPerTx", "0")}>Allow</button>}
              </div>
              {p.limits[asset] && (
                <div className="grid grid-cols-2 gap-2">
                  <Input aria-label={`${asset} max per transaction`} placeholder="Max per transaction" value={p.limits[asset]!.maxPerTx} onChange={(e) => limit(asset, "maxPerTx", e.target.value)} />
                  <Input aria-label={`${asset} max per day`} placeholder="Max per day" value={p.limits[asset]!.maxPerDay} onChange={(e) => limit(asset, "maxPerDay", e.target.value)} />
                </div>
              )}
            </div>
          ))}
          <div className="space-y-1">
            <Label htmlFor="pol-rcpt">Allowed recipients (one per line; empty = any)</Label>
            <textarea id="pol-rcpt" className="w-full rounded-md border bg-transparent p-2 font-mono text-xs h-20" value={recipients} onChange={(e) => setRecipients(e.target.value)} />
          </div>
          {wallet.chain === "evm" && (
            <div className="space-y-1">
              <Label htmlFor="pol-ctr">Contracts it may call (one per line; empty = no contract calls)</Label>
              <textarea id="pol-ctr" className="w-full rounded-md border bg-transparent p-2 font-mono text-xs h-16" value={contracts} onChange={(e) => setContracts(e.target.value)} />
            </div>
          )}
          {error && <p className="text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={save} disabled={busy}>{busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save policy</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ShroudPanel({ orgId, isOwner, secrets, agentName, agents }: {
  orgId: string;
  isOwner: boolean;
  secrets: SecretRow[];
  agentName: (id: string) => string;
  agents: Agent[];
}) {
  const [cfg, setCfg] = useState<ShroudSettings | null>(null);
  const [events, setEvents] = useState<ShroudEventRow[]>([]);
  const [halts, setHalts] = useState<ShroudHaltRow[]>([]);
  const [haltTarget, setHaltTarget] = useState("");
  const [models, setModels] = useState("");
  const [domains, setDomains] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<{ config: ShroudSettings; events: ShroudEventRow[]; halts: ShroudHaltRow[] }>(`/api/vault/shroud?orgId=${orgId}`);
      setCfg(d.config);
      setEvents(d.events);
      setHalts(d.halts || []);
      setModels(d.config.allowedModels.join(", "));
      setDomains(d.config.blockedDomains.join(", "));
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }, [orgId]);
  useEffect(() => { load(); }, [load]);

  if (!cfg) return <Loading />;
  const set = (patch: Partial<ShroudSettings>) => setCfg({ ...cfg, ...patch });

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/vault/shroud`, { method: "PUT", body: JSON.stringify({ orgId, ...cfg, allowedModels: models, blockedDomains: domains }) });
      setMsg({ ok: true, text: "Saved." });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const killSwitch = async (action: "halt" | "resume", agentId: string) => {
    setMsg(null);
    try {
      await api(`/api/vault/shroud`, { method: "POST", body: JSON.stringify({ orgId, action, agentId }) });
      setMsg({ ok: true, text: action === "halt" ? `${agentName(agentId)} halted.` : `${agentName(agentId)} resumed.` });
      setHaltTarget("");
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const togglePii = (kind: string, on: boolean) =>
    set({ piiRedaction: on ? [...cfg.piiRedaction, kind] : cfg.piiRedaction.filter((k) => k !== kind) });

  const secretSelect = (provider: "anthropic" | "openai", label: string) => (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Select value={cfg.providerSecrets[provider] || "none"} disabled={!isOwner}
        onValueChange={(v) => set({ providerSecrets: { ...cfg.providerSecrets, [provider]: v === "none" ? undefined : v } })}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Not used</SelectItem>
          {secrets.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground max-w-3xl">
        Agents send their model calls through Swarm Protocol instead of straight to Anthropic or OpenAI. Each request is checked for prompt
        injection and leaked secrets, secrets are removed before they reach the provider, and replies are cleaned of data-exfiltration links.
        Agents never hold your LLM keys: they use a short-lived Swarm Protocol token, and the proxy adds your key from the vault.
      </p>

      <Card>
        <CardContent className="p-4 space-y-4">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={cfg.enabled} disabled={!isOwner} onChange={(e) => set({ enabled: e.target.checked })} />
            Proxy on for this organization
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            {secretSelect("anthropic", "Anthropic key (vault secret)")}
            {secretSelect("openai", "OpenAI key (vault secret)")}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="sh-models">Allowed models (empty = any)</Label>
              <Input id="sh-models" disabled={!isOwner} placeholder="claude-sonnet-5-5, gpt-5" value={models} onChange={(e) => setModels(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-domains">Blocked domains</Label>
              <Input id="sh-domains" disabled={!isOwner} placeholder="pastebin.com, *.ngrok.io" value={domains} onChange={(e) => setDomains(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-max">Max output tokens per request (0 = no cap)</Label>
              <Input id="sh-max" type="number" min={0} disabled={!isOwner} value={cfg.maxTokensPerRequest} onChange={(e) => set({ maxTokensPerRequest: Number(e.target.value) || 0 })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-budget">Daily tokens per agent (0 = unlimited)</Label>
              <Input id="sh-budget" type="number" min={0} disabled={!isOwner} value={cfg.dailyTokenBudgetPerAgent} onChange={(e) => set({ dailyTokenBudgetPerAgent: Number(e.target.value) || 0 })} />
            </div>
            <div className="space-y-1">
              <Label>Suspicious requests</Label>
              <Select value={cfg.injectionAction} disabled={!isOwner} onValueChange={(v) => set({ injectionAction: v as "block" | "flag" })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="block">Block them</SelectItem>
                  <SelectItem value="flag">Let them through, but flag them</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-th">Risk score threshold (1–100, default 40)</Label>
              <Input id="sh-th" type="number" min={1} max={100} disabled={!isOwner} value={cfg.injectionThreshold} onChange={(e) => set({ injectionThreshold: Number(e.target.value) || 40 })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-cap-agent">Daily spend cap per agent, USD (0 = none)</Label>
              <Input id="sh-cap-agent" type="number" min={0} step="0.5" disabled={!isOwner} value={cfg.dailySpendCapUsdPerAgent} onChange={(e) => set({ dailySpendCapUsdPerAgent: Number(e.target.value) || 0 })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-cap-org">Daily spend cap for the org, USD (0 = none)</Label>
              <Input id="sh-cap-org" type="number" min={0} step="1" disabled={!isOwner} value={cfg.dailySpendCapUsdOrg} onChange={(e) => set({ dailySpendCapUsdOrg: Number(e.target.value) || 0 })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-loop-min">Loop guard: halt above N requests/minute per agent (0 = off)</Label>
              <Input id="sh-loop-min" type="number" min={0} disabled={!isOwner} value={cfg.loopGuardPerMinute} onChange={(e) => set({ loopGuardPerMinute: Number(e.target.value) || 0 })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sh-loop-rep">Loop guard: halt after N identical requests in a row (0 = off)</Label>
              <Input id="sh-loop-rep" type="number" min={0} disabled={!isOwner} value={cfg.loopGuardRepeats} onChange={(e) => set({ loopGuardRepeats: Number(e.target.value) || 0 })} />
            </div>
          </div>
          <div className="space-y-1">
            <Label>Mask personal data before it reaches the model</Label>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {PII_OPTIONS.map(([kind, label]) => (
                <label key={kind} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" disabled={!isOwner} checked={cfg.piiRedaction.includes(kind)} onChange={(e) => togglePii(kind, e.target.checked)} />
                  {label}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              The model sees placeholders like [EMAIL_1]; non-streaming replies get the real values back, so tool calls still work. Spend is an
              estimate from list prices.
            </p>
          </div>
          {msg && <p className={`text-sm ${msg.ok ? "text-emerald-500" : "text-red-500"}`}>{msg.text}</p>}
          {isOwner && <div className="flex justify-end"><Button onClick={save} disabled={busy}>{busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save</Button></div>}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 space-y-3 text-sm">
          <p className="font-medium">Kill switch</p>
          {halts.length === 0 ? <p className="text-xs text-muted-foreground">No agents halted.</p> : (
            <ul className="space-y-2">
              {halts.map((h) => (
                <li key={h.agentId} className="flex flex-wrap items-center justify-between gap-2 rounded border border-red-500/40 p-2">
                  <div>
                    <div className="font-medium">{agentName(h.agentId)}</div>
                    <div className="text-xs text-muted-foreground">{h.reason} · {h.by === "loop-guard" ? "loop guard" : "admin"} · {fmtTime(h.at)}</div>
                  </div>
                  {isOwner && <Button size="sm" variant="outline" onClick={() => killSwitch("resume", h.agentId)}>Resume</Button>}
                </li>
              ))}
            </ul>
          )}
          {isOwner && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={haltTarget || "none"} onValueChange={(v) => setHaltTarget(v === "none" ? "" : v)}>
                <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Pick an agent…</SelectItem>
                  {agents.filter((a) => !halts.some((h) => h.agentId === a.id)).map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button size="sm" variant="destructive" disabled={!haltTarget} onClick={() => killSwitch("halt", haltTarget)}>Halt its LLM calls</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 space-y-2 text-sm">
          <p className="font-medium">Point an agent at the proxy</p>
          <pre className="bg-muted rounded p-3 text-xs font-mono overflow-x-auto">{[
            "# on the agent's machine",
            "export AG_TOKEN=$(node agent-guild.mjs token --scopes llm:proxy --ttl 8h)",
            "",
            "# Anthropic SDK",
            'new Anthropic({ baseURL: "https://swarmprotocol.fun/api/v1/shroud/anthropic", apiKey: process.env.AG_TOKEN })',
            "",
            "# OpenAI SDK",
            'new OpenAI({ baseURL: "https://swarmprotocol.fun/api/v1/shroud/openai/v1", apiKey: process.env.AG_TOKEN })',
          ].join("\n")}</pre>
          <p className="text-xs text-muted-foreground">Streaming works. Reply cleaning applies to non-streaming calls; streamed replies pass through unchanged (requests are still checked).</p>
        </CardContent>
      </Card>

      {events.length === 0 ? <Empty text="No proxied calls yet." /> : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground border-b">
                <tr>
                  <th className="text-left font-medium p-3">When</th>
                  <th className="text-left font-medium p-3">Agent</th>
                  <th className="text-left font-medium p-3 hidden md:table-cell">Model</th>
                  <th className="text-left font-medium p-3">Result</th>
                  <th className="text-left font-medium p-3 hidden lg:table-cell">Signals</th>
                  <th className="text-right font-medium p-3 hidden md:table-cell">Tokens</th>
                  <th className="text-right font-medium p-3 hidden md:table-cell">Est. cost</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} className="border-b last:border-0 align-top">
                    <td className="p-3 text-xs whitespace-nowrap">{fmtTime(e.at)}</td>
                    <td className="p-3 text-xs">{agentName(e.agentId)}</td>
                    <td className="p-3 text-xs font-mono hidden md:table-cell">{e.model}{e.stream ? " (stream)" : ""}</td>
                    <td className="p-3 text-xs">
                      {e.killSwitch ? <Badge variant="destructive">Stopped · {e.killSwitch.replace(/_/g, " ")}</Badge>
                        : e.blocked ? <Badge variant="destructive">Blocked · {e.score}</Badge>
                        : e.score > 0 || e.responseSignals.length ? <Badge variant="outline">Flagged · {e.score}</Badge>
                        : <span className="text-muted-foreground">{e.status}</span>}
                      {e.redactions.length > 0 && <div className="text-muted-foreground mt-0.5">{e.redactions.length} secret(s) removed</div>}
                      {e.pii && e.pii.length > 0 && <div className="text-muted-foreground mt-0.5">PII masked: {e.pii.join(", ")}</div>}
                    </td>
                    <td className="p-3 text-[11px] text-muted-foreground font-mono hidden lg:table-cell break-all">{[...e.signals, ...e.responseSignals].join(" · ")}</td>
                    <td className="p-3 text-xs text-right tabular-nums hidden md:table-cell">{e.inputTokens + e.outputTokens}</td>
                    <td className="p-3 text-xs text-right tabular-nums hidden md:table-cell">{e.microUsd ? `$${(e.microUsd / 1_000_000).toFixed(4)}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function RuntimeDialog({ open, onClose, computers, agents, bindings, onConnect }: {
  open: boolean;
  onClose: () => void;
  computers: ComputerRow[];
  agents: Agent[];
  bindings: BindingRow[];
  onConnect: (payload: { computerId: string; agentId: string; scopes: string[]; bindings?: string[] }) =>
    Promise<{ error: string | null; result: { pushed: boolean; pushError: string | null; installCommand: string } | null }>;
}) {
  const [computerId, setComputerId] = useState("");
  const [agentId, setAgentId] = useState("");
  const [scopes, setScopes] = useState<string[]>(["bindings:list", "bindings:execute"]);
  const [onlyBindings, setOnlyBindings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ pushed: boolean; pushError: string | null; installCommand: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setComputerId(computers[0]?.id || ""); setAgentId(agents[0]?.id || "");
    setScopes(["bindings:list", "bindings:execute"]); setOnlyBindings([]); setError(null); setResult(null);
  }, [open, computers, agents]);

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const connect = async () => {
    setBusy(true);
    const res = await onConnect({ computerId, agentId, scopes, ...(onlyBindings.length ? { bindings: onlyBindings } : {}) });
    setBusy(false);
    setError(res.error);
    if (res.result) setResult(res.result);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Connect a machine to the vault</DialogTitle></DialogHeader>
        {result ? (
          <div className="space-y-3 text-sm">
            {result.pushed
              ? <p>Installed on the machine. It&apos;s connected as soon as the install finishes.</p>
              : <p>Couldn&apos;t install automatically{result.pushError ? ` (${result.pushError})` : ""}. Run this on the machine within 10 minutes. The code inside works once.</p>}
            {!result.pushed && <pre className="bg-muted rounded p-2 text-[11px] font-mono whitespace-pre-wrap break-all max-h-64 overflow-y-auto">{result.installCommand}</pre>}
            <div className="flex justify-end gap-2">
              {!result.pushed && <Button variant="outline" onClick={() => navigator.clipboard.writeText(result.installCommand)}>Copy command</Button>}
              <Button onClick={onClose}>Done</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Machine</Label>
                <Select value={computerId} onValueChange={setComputerId}>
                  <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>{computers.map((c) => <SelectItem key={c.id} value={c.id}>{c.name} ({c.status})</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Acts as agent</Label>
                <Select value={agentId} onValueChange={setAgentId}>
                  <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>{agents.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Allowed</Label>
              {[["bindings:list", "List bindings"], ["bindings:execute", "Call APIs through bindings"], ["llm:proxy", "Use the LLM proxy"]].map(([v, label]) => (
                <label key={v} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={scopes.includes(v)} onChange={() => setScopes(toggle(scopes, v))} />{label}
                </label>
              ))}
            </div>
            {bindings.length > 0 && (
              <div className="space-y-2">
                <Label>Only these bindings (leave empty for all the agent may use)</Label>
                <div className="flex flex-wrap gap-2">
                  {bindings.filter((b) => !b.revoked).map((b) => (
                    <button key={b.id} type="button" onClick={() => setOnlyBindings(toggle(onlyBindings, b.name))}
                      className={`px-2.5 py-1 rounded border text-xs font-mono ${onlyBindings.includes(b.name) ? "border-primary bg-primary/10" : "border-border text-muted-foreground"}`}>
                      {b.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {error && <p className="text-sm text-red-500">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={connect} disabled={busy || !computerId || !agentId || !scopes.length}>
                {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Connect
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RotationDialog({ secret, onClose, onSave }: {
  secret: SecretRow | null;
  onClose: () => void;
  onSave: (policy: { intervalDays: number; mode: "remind" | "webhook"; webhookUrl?: string } | null) => Promise<{ error: string | null; signingSecret: string | null }>;
}) {
  const [days, setDays] = useState("30");
  const [mode, setMode] = useState<"remind" | "webhook">("remind");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shownSecret, setShownSecret] = useState<string | null>(null);

  useEffect(() => {
    if (!secret) return;
    setDays(String(secret.rotation?.intervalDays ?? 30));
    setMode(secret.rotation?.mode ?? "remind");
    setUrl(secret.rotation?.webhookUrl ?? "");
    setError(null);
    setShownSecret(null);
  }, [secret]);

  const save = async (policy: Parameters<typeof onSave>[0]) => {
    setBusy(true);
    const { error: err, signingSecret } = await onSave(policy);
    setBusy(false);
    setError(err);
    if (err) return;
    if (signingSecret) setShownSecret(signingSecret);
    else onClose();
  };

  return (
    <Dialog open={Boolean(secret)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rotation for {secret?.name}</DialogTitle>
        </DialogHeader>
        {shownSecret ? (
          <div className="space-y-3 text-sm">
            <p>Saved. Your webhook should check each request&apos;s <code className="text-xs">x-agent-guild-signature</code> header with this signing secret. <span className="font-medium">It won&apos;t be shown again.</span></p>
            <pre className="bg-muted rounded p-2 text-xs font-mono break-all whitespace-pre-wrap">{shownSecret}</pre>
            <p className="text-xs text-muted-foreground">
              Signature = <code>sha256=</code> + hex HMAC-SHA256(secret, <code>{"`${x-agent-guild-timestamp}.${body}`"}</code>). Reply with <code>{'{"value": "<new key>"}'}</code>.
            </p>
            <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="rot-days">Rotate every (days)</Label>
              <Input id="rot-days" type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>When it&apos;s due</Label>
              <Select value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="remind">Flag it as overdue (rotate by hand)</SelectItem>
                  <SelectItem value="webhook">Call my webhook for a new key</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {mode === "webhook" && (
              <div className="space-y-1">
                <Label htmlFor="rot-url">Webhook URL</Label>
                <Input id="rot-url" placeholder="https://ops.example.com/rotate-stripe" value={url} onChange={(e) => setUrl(e.target.value)} />
                <p className="text-xs text-muted-foreground">We POST a signed request; your endpoint creates a new key at the provider and replies with it.</p>
              </div>
            )}
            {error && <p className="text-sm text-red-500">{error}</p>}
            <div className="flex justify-between gap-2">
              {secret?.rotation
                ? <Button variant="ghost" disabled={busy} onClick={() => save(null)}>Turn off</Button>
                : <span />}
              <div className="flex gap-2">
                <Button variant="outline" onClick={onClose}>Cancel</Button>
                <Button disabled={busy || !Number(days) || (mode === "webhook" && !url)}
                  onClick={() => save({ intervalDays: Number(days), mode, ...(mode === "webhook" ? { webhookUrl: url } : {}) })}>
                  {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function BindingDialog({ open, onClose, secrets, agents, onSubmit }: {
  open: boolean;
  onClose: () => void;
  secrets: SecretRow[];
  agents: Agent[];
  onSubmit: (payload: Record<string, unknown>) => Promise<string | null>;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [secretId, setSecretId] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://");
  const [style, setStyle] = useState<BindingRow["auth"]["style"]>("bearer");
  const [header, setHeader] = useState("X-API-Key");
  const [prefix, setPrefix] = useState("");
  const [param, setParam] = useState("api_key");
  const [username, setUsername] = useState("");
  const [methods, setMethods] = useState<string[]>(["GET"]);
  const [paths, setPaths] = useState("/");
  const [allAgents, setAllAgents] = useState(false);
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [limit, setLimit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(""); setDescription(""); setSecretId(secrets[0]?.id || ""); setBaseUrl("https://"); setStyle("bearer");
    setMethods(["GET"]); setPaths("/"); setAllAgents(false); setAgentIds([]); setLimit(""); setError(null);
  }, [open, secrets]);

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const submit = async () => {
    setBusy(true);
    const auth = style === "header" ? { style, header, ...(prefix ? { prefix } : {}) }
      : style === "query" ? { style, param }
      : style === "basic" ? { style, username }
      : { style };
    const err = await onSubmit({
      name, description, secretId, baseUrl, auth,
      allowedMethods: methods,
      allowedPaths: paths.split(",").map((p) => p.trim()).filter(Boolean),
      agentIds: allAgents ? ["*"] : agentIds,
      maxCallsPerHour: Number(limit) || 0,
    });
    setBusy(false);
    setError(err);
    if (!err) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New binding</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="b-name">Name</Label>
              <Input id="b-name" placeholder="stripe-api" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} />
            </div>
            <div className="space-y-1">
              <Label>Secret</Label>
              <Select value={secretId} onValueChange={setSecretId}>
                <SelectTrigger><SelectValue placeholder="Choose a secret" /></SelectTrigger>
                <SelectContent>{secrets.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="b-desc">Description (optional)</Label>
            <Input id="b-desc" placeholder="Read account balance" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="b-url">Base URL</Label>
            <Input id="b-url" placeholder="https://api.stripe.com" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            <p className="text-xs text-muted-foreground">HTTPS only. Agents can only reach paths under this URL; redirects aren&apos;t followed.</p>
          </div>

          <div className="space-y-2">
            <Label>How the key is sent</Label>
            <Select value={style} onValueChange={(v) => setStyle(v as typeof style)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="bearer">Authorization: Bearer &lt;key&gt;</SelectItem>
                <SelectItem value="header">Custom header</SelectItem>
                <SelectItem value="query">Query parameter</SelectItem>
                <SelectItem value="basic">HTTP Basic (key as password)</SelectItem>
              </SelectContent>
            </Select>
            {style === "header" && (
              <div className="grid grid-cols-2 gap-3">
                <Input aria-label="Header name" placeholder="X-API-Key" value={header} onChange={(e) => setHeader(e.target.value)} />
                <Input aria-label="Value prefix" placeholder="Prefix (optional)" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
              </div>
            )}
            {style === "query" && <Input aria-label="Query parameter" placeholder="api_key" value={param} onChange={(e) => setParam(e.target.value)} />}
            {style === "basic" && <Input aria-label="Username" placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} />}
          </div>

          <div className="space-y-2">
            <Label>Allowed methods</Label>
            <div className="flex flex-wrap gap-2">
              {METHODS.map((m) => (
                <button key={m} type="button" onClick={() => setMethods(toggle(methods, m))}
                  className={`px-2.5 py-1 rounded border text-xs font-mono ${methods.includes(m) ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground"}`}>
                  {m}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="b-paths">Allowed path prefixes</Label>
            <Input id="b-paths" placeholder="/v1/balance, /v1/charges" value={paths} onChange={(e) => setPaths(e.target.value)} />
            <p className="text-xs text-muted-foreground">Comma-separated. <code>/</code> allows everything under the base URL.</p>
          </div>

          <div className="space-y-2">
            <Label>Agents that may use it</Label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={allAgents} onChange={(e) => setAllAgents(e.target.checked)} />
              Every agent in this organization
            </label>
            {!allAgents && (
              <div className="max-h-40 overflow-y-auto rounded border p-2 space-y-1">
                {agents.length === 0 && <p className="text-xs text-muted-foreground">No agents in this organization yet.</p>}
                {agents.map((a) => (
                  <label key={a.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={agentIds.includes(a.id)} onChange={() => setAgentIds(toggle(agentIds, a.id))} />
                    {a.name}
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="b-limit">Max calls per hour (optional)</Label>
            <Input id="b-limit" type="number" min={0} placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </div>
          {error && <p className="text-sm text-red-500">{error}</p>}

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} disabled={busy || name.length < 2 || !secretId || !methods.length || (!allAgents && !agentIds.length)}>
              {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Create binding
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
