"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export default function ClearSessionPage() {
  const router = useRouter();
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState("");

  const handleClearSession = async () => {
    setClearing(true);
    setMessage("");

    try {
      // Call logout endpoint to clear session
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
      });

      if (res.ok) {
        setMessage("✅ Session cleared! Redirecting to home...");
        setTimeout(() => {
          router.push("/");
        }, 1500);
      } else {
        setMessage("❌ Failed to clear session");
      }
    } catch (err) {
      setMessage("❌ Error: " + String(err));
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="max-w-md w-full p-8 bg-muted/50 rounded-lg border border-amber-500/20 text-center">
        <h1 className="text-2xl font-bold text-amber-500 mb-4">
          Clear Session
        </h1>
        <p className="text-foreground/85 mb-6">
          Click the button below to sign out and clear your current session.
        </p>
        <Button
          onClick={handleClearSession}
          disabled={clearing}
          className="w-full bg-primary hover:bg-primary/85 text-primary-foreground font-semibold"
        >
          {clearing ? "Clearing..." : "Clear Session & Logout"}
        </Button>
        {message && (
          <p className="mt-4 text-sm text-foreground/85">{message}</p>
        )}
      </div>
    </div>
  );
}
