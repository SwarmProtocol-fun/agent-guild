/** Login — one field for an email or phone number. Also where emailed sign-in links land. */
"use client";

import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { ConfirmationResult } from "firebase/auth";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/contexts/SessionContext";
import { safeRedirectPath } from "@/lib/safe-redirect";
import {
  completeEmailLink, completePhoneCode, isEmailLink, loginErrorMessage,
  parseIdentifier, pendingEmail, sendEmailLink, sendPhoneCode,
} from "@/lib/auth/login";

type Step =
  | { name: "start" }
  | { name: "email-sent"; email: string }
  | { name: "code"; phone: string; confirmation: ConfirmationResult }
  /** Link opened in a browser that didn't request it: Firebase needs the address again. */
  | { name: "confirm-email"; href: string }
  | { name: "finishing" };

function LoginForm() {
  const router = useRouter();
  const redirect = safeRedirectPath(useSearchParams().get("redirect"));
  const { authenticated, loading, refresh } = useSession();
  const [step, setStep] = useState<Step>({ name: "start" });
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const captchaRef = useRef<HTMLDivElement>(null);
  const linkHandled = useRef(false);

  useEffect(() => {
    if (!loading && authenticated) router.replace(redirect);
  }, [authenticated, loading, redirect, router]);

  const go = useCallback((next: Step) => {
    setStep(next);
    setValue("");
    setError(null);
  }, []);

  const finishLink = useCallback(async (email: string, href: string) => {
    go({ name: "finishing" });
    try {
      await completeEmailLink(email, href);
      await refresh();
    } catch (err) {
      const wrongEmail = (err as { code?: string }).code === "auth/invalid-email";
      go(wrongEmail ? { name: "confirm-email", href } : { name: "start" });
      setError(loginErrorMessage(err));
    }
  }, [go, refresh]);

  useEffect(() => {
    // Links are single-use, so handle one exactly once.
    if (loading || authenticated || linkHandled.current) return;
    const href = window.location.href;
    if (!isEmailLink(href)) return;
    linkHandled.current = true;
    const email = pendingEmail();
    if (email) void finishLink(email, href);
    else go({ name: "confirm-email", href });
  }, [loading, authenticated, finishLink, go]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (step.name === "start") {
        const id = parseIdentifier(value);
        if (id.kind === "email") {
          await sendEmailLink(id.value, redirect);
          go({ name: "email-sent", email: id.value });
        } else {
          const confirmation = await sendPhoneCode(id.value, captchaRef.current!);
          go({ name: "code", phone: id.value, confirmation });
        }
      } else if (step.name === "code") {
        await completePhoneCode(step.confirmation, value.trim());
        go({ name: "finishing" });
        await refresh();
      } else if (step.name === "confirm-email") {
        const id = parseIdentifier(value);
        if (id.kind !== "email") throw new Error("Enter the email address the link was sent to.");
        await finishLink(id.value, step.href);
      }
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const errorText = error && <p id="login-error" role="alert" className="text-sm text-destructive">{error}</p>;
  const startOver = (
    <button type="button" onClick={() => go({ name: "start" })} className="text-sm text-muted-foreground hover:text-foreground">
      Use a different email or number
    </button>
  );
  const submitButton = (label: string) => (
    <Button type="submit" className="w-full" disabled={busy || !value.trim()}>
      {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{label}
    </Button>
  );
  const field = { value, onChange: (e: { target: { value: string } }) => setValue(e.target.value), autoFocus: true, "aria-invalid": !!error, "aria-describedby": error ? "login-error" : undefined };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm space-y-6">
        <Link href="/" className="flex items-center gap-2.5">
          <Image src="/logo.png" alt="" width={28} height={28} />
          <span className="font-display text-lg font-semibold tracking-tight">Swarm Protocol</span>
        </Link>

        {loading || authenticated || step.name === "finishing" ? (
          <div role="status" className="flex items-center gap-3 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> Signing you in…
          </div>
        ) : step.name === "email-sent" ? (
          <div className="space-y-4">
            <h1 className="text-2xl font-semibold">Check your email</h1>
            <p className="text-muted-foreground">We sent a sign-in link to <strong className="text-foreground">{step.email}</strong>. Open it on this device to finish.</p>
            {startOver}
          </div>
        ) : step.name === "code" ? (
          <form onSubmit={submit} className="space-y-4">
            <h1 className="text-2xl font-semibold">Enter your code</h1>
            <label htmlFor="login-code" className="block text-muted-foreground">We texted a 6-digit code to {step.phone}.</label>
            <Input key="code" id="login-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} {...field} />
            {errorText}
            {submitButton("Sign in")}
            {startOver}
          </form>
        ) : step.name === "confirm-email" ? (
          <form onSubmit={submit} className="space-y-4">
            <h1 className="text-2xl font-semibold">Confirm your email</h1>
            <label htmlFor="login-email" className="block text-muted-foreground">Enter the address this sign-in link was sent to.</label>
            <Input key="email" id="login-email" type="email" autoComplete="email" {...field} />
            {errorText}
            {submitButton("Sign in")}
            {startOver}
          </form>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <h1 className="text-2xl font-semibold">Sign in or create an account</h1>
            <label htmlFor="login-id" className="block text-muted-foreground">Email or phone number</label>
            <Input key="id" id="login-id" autoComplete="username" placeholder="you@example.com or +1 415 555 0123" {...field} />
            {errorText}
            {submitButton("Continue")}
            <p className="text-xs text-muted-foreground">No password. We&apos;ll email you a link or text you a code; carrier message rates may apply.</p>
          </form>
        )}
        <div ref={captchaRef} />
      </div>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
