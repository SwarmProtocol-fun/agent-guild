/** The signed-in user's account id, from the server-backed session. */
"use client";

import { useMemo } from "react";
import { useSession } from "@/contexts/SessionContext";

export function useAuthAddress(): string | null {
    const { authenticated, address } = useSession();
    return authenticated ? address : null;
}

/** Same, shaped `{ address }` or undefined. This is who the user is, not a wallet that can sign. */
export function useSessionAccount(): { address: string } | undefined {
    const address = useAuthAddress();
    return useMemo(() => (address ? { address } : undefined), [address]);
}
