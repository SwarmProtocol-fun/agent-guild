/** Link to /login that carries along any ?redirect= the visitor arrived with. */
"use client";

import type { ComponentProps } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";

export function LoginButton({ children = "Sign in", ...props }: Omit<ComponentProps<typeof Button>, "asChild">) {
  const redirect = useSearchParams().get("redirect");
  return (
    <Button asChild {...props}>
      <Link href={redirect ? `/login?redirect=${encodeURIComponent(redirect)}` : "/login"}>{children}</Link>
    </Button>
  );
}
