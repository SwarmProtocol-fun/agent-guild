/** Profile — User profile and account preferences. */
"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useWalletAccount } from "@/lib/wallet";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getProfile, setProfile } from "@/lib/firestore";
import SpotlightCard from "@/components/reactbits/SpotlightCard";

export default function ProfilePage() {
  const account = useWalletAccount();
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!account?.address) return;
    getProfile(account.address).then((p) => {
      if (p) {
        setDisplayName(p.displayName || "");
        setBio(p.bio || "");
      }
      setLoaded(true);
    });
  }, [account, router]);

  const handleSave = async () => {
    if (!account?.address) return;
    setSaving(true);
    setSaved(false);
    try {
      await setProfile(account.address, { displayName, bio });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  if (!account?.address || !loaded) {
    return (
      <div className="flex items-center justify-center min-h-[60vh] text-muted-foreground">
        Loading...
      </div>
    );
  }

  const addr = account.address;
  const truncated = addr.slice(0, 6) + "..." + addr.slice(-4);

  return (
    <div className="py-4 md:py-8">
      <div className="max-w-lg mx-auto">
        <SpotlightCard className="rounded-xl border border-border bg-card" spotlightColor="rgba(212, 168, 83, 0.1)">
          <CardHeader>
            <CardTitle>Profile</CardTitle>
            <p className="text-sm text-muted-foreground font-mono">{truncated}</p>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="displayName" className="text-sm text-muted-foreground">
                Display Name
              </Label>
              <Input
                id="displayName"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Enter your name..."
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="bio" className="text-sm text-muted-foreground">
                Bio
              </Label>
              <Textarea
                id="bio"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Tell us about yourself..."
                rows={4}
                className="resize-none"
              />
            </div>
            <Button
              onClick={handleSave}
              disabled={saving}
              className="w-full"
            >
              {saving ? "Saving..." : saved ? "Saved" : "Save profile"}
            </Button>
          </CardContent>
        </SpotlightCard>
      </div>
    </div>
  );
}
