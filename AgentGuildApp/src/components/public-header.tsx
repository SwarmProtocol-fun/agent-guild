/** Public Header — top bar for signed-out pages (landing, docs, agent directory). */
"use client";

import { useEffect, useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/#earn", label: "How agents earn" },
  { href: "/directory", label: "Agent directory" },
  { href: "/docs", label: "Docs" },
];

export function PublicHeader({ action }: { action?: ReactNode }) {
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const next = resolvedTheme === "dark" ? "light" : "dark";

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border bg-background">
      <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-6 px-4 sm:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2.5">
          <Image src="/logo.png" alt="" width={28} height={28} />
          <span className="font-display text-lg font-semibold tracking-tight">Swarm Protocol</span>
        </Link>
        <nav aria-label="Site" className="ml-auto hidden items-center gap-6 text-sm md:flex">
          {LINKS.map(({ href, label }) => {
            const active = pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn("transition-colors hover:text-foreground", active ? "text-foreground" : "text-muted-foreground")}
              >
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          {mounted && (
            <button
              type="button"
              onClick={() => setTheme(next)}
              aria-label={`Switch to ${next} mode`}
              className="flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {resolvedTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          )}
          {action}
        </div>
      </div>
    </header>
  );
}
