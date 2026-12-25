/** Admin: third-party mods, their off switch, and recent calls. */
"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/contexts/SessionContext";
import { isPlatformAdmin } from "@/lib/platform-admins";

interface Mod { id: string; name: string; version: string; baseUrl: string; permissions: string[]; publisher: string; status: "active" | "disabled"; disabledReason?: string }
interface Call { id: string; modId: string; orgId: string; callerKind: string; callerId: string; tool: string; status: number; ms: number; error: string | null; at: number | null }

export default function RemoteModsAdminPage() {
  const { address } = useSession();
  const isAdmin = isPlatformAdmin(address);
  const [mods, setMods] = useState<Mod[]>([]);
  const [calls, setCalls] = useState<Call[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/marketplace/remote");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setMods(data.mods);
      setCalls(data.calls);
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn't load third-party mods");
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { if (isAdmin) void load(); }, [isAdmin, load]);

  async function toggle(mod: Mod) {
    const action = mod.status === "active" ? "disable" : "enable";
    let reason = "";
    if (action === "disable") {
      const answer = window.prompt(`Turn off ${mod.name} for every organization? Add a reason:`);
      if (answer === null) return;
      reason = answer;
    }
    setBusy(true);
    const res = await fetch("/api/admin/marketplace/remote", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modId: mod.id, action, reason }),
    }).catch(() => null);
    await load();
    if (!res?.ok) setError(`Couldn't ${action} ${mod.name}`);
  }

  if (!isAdmin) return <div className="p-6 text-sm text-muted-foreground">Platform admin wallet required.</div>;

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <Link href="/admin/marketplace" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3 w-3" /> Marketplace Admin</Link>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Third-party mods</h1>
        <Button variant="outline" size="sm" onClick={load} disabled={busy}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button>
      </div>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

      <div className="space-y-2">
        {!mods.length && !busy && <p className="text-sm text-muted-foreground">No third-party mods approved yet.</p>}
        {mods.map((m) => (
          <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/50 p-4">
            <div className="min-w-0">
              <p className="font-medium">{m.name} <span className="font-mono text-xs text-muted-foreground">{m.id} v{m.version}</span></p>
              <p className="break-all text-xs text-muted-foreground">{m.baseUrl} · {m.publisher} · {m.permissions.join(", ") || "no identity access"}</p>
              {m.status === "disabled" && <p className="text-xs text-red-400">Off for everyone{m.disabledReason ? `: ${m.disabledReason}` : ""}</p>}
            </div>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => toggle(m)}>{m.status === "active" ? "Turn off" : "Turn on"}</Button>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card/50 p-4">
        <h2 className="mb-3 text-sm font-medium">Latest calls</h2>
        <table className="w-full text-left text-xs">
          <thead className="text-muted-foreground"><tr>{["Time", "Mod", "Tool", "Org", "Caller", "Status", "ms", "Error"].map((h) => <th key={h} className="py-1 pr-3 font-normal">{h}</th>)}</tr></thead>
          <tbody>
            {calls.map((c) => (
              <tr key={c.id} className="border-t border-border">
                <td className="whitespace-nowrap py-1 pr-3">{c.at ? new Date(c.at).toLocaleString() : ""}</td>
                <td className="pr-3">{c.modId}</td><td className="pr-3">{c.tool}</td><td className="pr-3">{c.orgId}</td>
                <td className="pr-3">{c.callerKind} {c.callerId.slice(0, 12)}</td>
                <td className={`pr-3 ${c.status >= 400 ? "text-red-400" : ""}`}>{c.status}</td><td className="pr-3">{c.ms}</td><td>{c.error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
