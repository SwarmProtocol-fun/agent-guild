"use client";
/** Card surface used across the dashboard. (The original ReactBits spotlight effect moved to a mod; `spotlightColor` is accepted and ignored.) */
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

interface SpotlightCardProps extends HTMLAttributes<HTMLDivElement> {
  spotlightColor?: string;
}

export default function SpotlightCard({ children, className, spotlightColor: _spotlightColor, ...props }: SpotlightCardProps) {
  return (
    <div className={cn("rounded-xl border border-border bg-card text-card-foreground", className)} {...props}>
      {children}
    </div>
  );
}
