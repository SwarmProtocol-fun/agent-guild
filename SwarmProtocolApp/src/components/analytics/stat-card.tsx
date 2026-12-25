/** Stat Card — Reusable analytics card with title, value, trend indicator, and optional sparkline. */
"use client";

import React from "react";
import { cn } from "@/lib/utils";
import SpotlightCard from "@/components/reactbits/SpotlightCard";
import DecryptedText from "@/components/reactbits/DecryptedText";
import { Glyph } from "@/components/glyph";

interface StatCardProps {
  title: string;
  value: string;
  icon: string | React.ComponentType<{ className?: string }>;
  change?: number;
  changeLabel?: string;
  prefix?: string;
}

export function StatCard({ title, value, icon: IconOrEmoji, change, changeLabel, prefix }: StatCardProps) {
  const isPositive = change !== undefined && change >= 0;
  const hasChange = change !== undefined && change !== 0;

  return (
    <SpotlightCard className="p-4 h-full">
        <div className="flex items-center justify-between mb-0.5">
          <DecryptedText
            text={title}
            speed={40}
            maxIterations={8}
            className="text-xs font-medium text-muted-foreground"
            encryptedClassName="text-xs font-medium text-muted-foreground"
            animateOn="view"
            sequential
            revealDirection="start"
          />
          {typeof IconOrEmoji === "string" ? (
            <Glyph icon={IconOrEmoji} className="h-4 w-4 text-muted-foreground" />
          ) : (
            <IconOrEmoji className="h-4 w-4 text-muted-foreground" />
          )}
        </div>
        <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
          {prefix}
          {value}
        </div>
        {(hasChange || changeLabel) && (
          <div className="flex items-center gap-1 mt-0.5">
            {hasChange && (
              <span
                className={cn(
                  "text-[10px] font-medium flex items-center gap-0.5",
                  isPositive ? "text-amber-600 dark:text-amber-400" : "text-red-500"
                )}
              >
                {isPositive ? "↑" : "↓"} {Math.abs(change).toFixed(1)}%
              </span>
            )}
            {changeLabel && (
              <span className="text-[10px] text-muted-foreground">{changeLabel}</span>
            )}
          </div>
        )}
    </SpotlightCard>
  );
}
