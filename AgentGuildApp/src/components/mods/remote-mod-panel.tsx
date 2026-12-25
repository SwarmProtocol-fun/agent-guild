/** Shows a third-party mod's panel through the sandboxed same-origin wrapper. */
"use client";

import { useOrg } from "@/contexts/OrgContext";

export function RemoteModPanel({ modId, panelId }: { modId: string; panelId: string }) {
  const { currentOrg } = useOrg();
  if (!currentOrg) return <div className="p-6 text-sm text-muted-foreground">Choose an organization to use this mod.</div>;
  const theme = typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light";
  const src = `/api/mods/frame/${encodeURIComponent(modId)}/${encodeURIComponent(panelId)}?orgId=${encodeURIComponent(currentOrg.id)}&theme=${theme}`;
  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col">
      <p className="border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
        Third-party mod. Never enter a seed phrase, private key or password here.
      </p>
      <iframe key={src} src={src} title="Third-party mod" className="w-full flex-1 border-0" />
    </div>
  );
}
