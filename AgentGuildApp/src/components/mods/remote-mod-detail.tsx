/** Market page for a third-party mod: what it does, what it can see, and the owner's install controls. */
"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2, ShieldAlert, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useOrg } from "@/contexts/OrgContext";
import { REMOTE_PERMISSIONS, type RemoteManifest, type RemotePermission } from "@/lib/mods/remote/manifest";

interface Detail {
  manifest: RemoteManifest;
  manifestHash: string;
  publisher: string;
  install: { enabled: boolean; permissions: RemotePermission[]; needsConsent: boolean } | null;
}

export function RemoteModDetail({ modId }: { modId: string }) {
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/remote-mods?orgId=${encodeURIComponent(orgId)}&modId=${encodeURIComponent(modId)}`);
      const data = await res.json();
      if (res.ok) { setDetail(data); setError(null); }
      else { setDetail(null); setError(data.error || "Couldn't load this mod"); }
    } catch {
      setError("Couldn't load this mod");
    } finally {
      setLoading(false);
    }
  }, [orgId, modId]);

  useEffect(() => { void load(); }, [load]);

  async function change(method: "POST" | "PATCH" | "DELETE", extra: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/remote-mods", {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orgId, modId, ...extra }),
      });
      if (!res.ok) { setError((await res.json().catch(() => ({}))).error || "That didn't work"); return; }
      window.dispatchEvent(new Event("agent-guild-inventory-changed"));
      await load();
    } catch {
      setError("That didn't work. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const back = (
    <Link href="/market?category=mods" className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" /> Back to Market
    </Link>
  );
  if (!orgId) return <div className="mx-auto max-w-4xl space-y-4 px-6 py-8">{back}<p>Choose an organization to see this mod.</p></div>;
  if (!detail) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 px-6 py-8">
        {back}
        {loading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : <p>{error}</p>}
      </div>
    );
  }

  const { manifest, install } = detail;
  const host = new URL(manifest.baseUrl).host;
  const fresh = !install || install.needsConsent;
  // Permissions added by a newer version stay off until the owner accepts them.
  const added = install && !install.needsConsent ? manifest.permissions.filter((p) => !install.permissions.includes(p)) : [];
  const accept = () => change("POST", { manifestHash: detail.manifestHash });

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-8">
      {back}
      <div>
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight">{manifest.name}</h1>
          <Badge variant="outline">v{manifest.version}</Badge>
          <Badge variant="outline" className="border-blue-500/20 text-blue-400">Third-party</Badge>
        </div>
        <p className="text-muted-foreground">{manifest.description}</p>
        <p className="mt-2 break-all text-xs text-muted-foreground">Published by <span className="font-mono">{detail.publisher}</span></p>
      </div>

      <Card className="space-y-3 border-amber-500/20 p-4">
        <h2 className="flex items-center gap-2 text-sm font-medium"><ShieldAlert className="h-4 w-4 text-amber-400" /> What installing allows</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>Your agents and members can send tool inputs to <span className="font-mono">{host}</span>, which Swarm doesn&apos;t control</li>
          {manifest.permissions.map((p) => (
            <li key={p}>{REMOTE_PERMISSIONS[p]}{added.includes(p) && <span className="text-amber-400"> (new, not allowed yet)</span>}</li>
          ))}
          {!manifest.permissions.length && <li>It sees anonymous IDs only, not your organization, agents or wallets</li>}
        </ul>
        {install?.needsConsent && <p className="text-sm text-amber-400">This mod moved to a different server. It stays off until the owner approves it again.</p>}
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {fresh && <Button disabled={busy} onClick={accept}>{install ? "Approve and reinstall" : "Allow and install"}</Button>}
          {added.length > 0 && <Button disabled={busy} onClick={accept}>Allow new permissions</Button>}
          {install && !fresh && (
            <Button variant="outline" disabled={busy} onClick={() => change("PATCH", { enabled: !install.enabled })}>
              {install.enabled ? "Turn off" : "Turn on"}
            </Button>
          )}
          {install && <Button variant="outline" disabled={busy} className="text-red-400" onClick={() => change("DELETE")}>Uninstall</Button>}
          <span className="text-xs text-muted-foreground">Only the organization owner can change this.</span>
        </div>
      </Card>

      {install?.enabled && !fresh && manifest.panels.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {manifest.panels.map((p) => <Button key={p.id} asChild variant="outline"><Link href={`/mods/${manifest.id}/${p.id}`}>Open {p.title}</Link></Button>)}
        </div>
      )}

      {manifest.tools.length > 0 && (
        <div className="space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-medium"><Wrench className="h-4 w-4" /> Tools for agents ({manifest.tools.length})</h2>
          {manifest.tools.map((t) => (
            <Card key={t.name} className="p-3">
              <p className="font-mono text-sm">{t.name}</p>
              <p className="text-sm text-muted-foreground">{t.description}</p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
