/** AgentAvatar — Agent picture that falls back to the agent's initial when the image is missing or fails to load. */
"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { getAgentAvatarUrl } from "@/lib/agent-avatar";

export function AgentAvatar({
  agent,
  className,
}: {
  agent: { name: string; type?: string; avatarUrl?: string };
  className?: string;
}) {
  const src = agent.avatarUrl || getAgentAvatarUrl(agent.name, agent.type);
  // Remember which URL failed, so a new upload gets a fresh try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  return (
    <span
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/15 text-sm font-semibold text-amber-700 dark:text-amber-300",
        className,
      )}
    >
      {failedSrc === src ? (
        agent.name.charAt(0).toUpperCase()
      ) : (
        <img src={src} alt="" className="h-full w-full object-cover" onError={() => setFailedSrc(src)} />
      )}
    </span>
  );
}
