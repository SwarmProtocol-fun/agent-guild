/** Docs Layout — Dual-mode: sidebar layout when logged in, standalone header when logged out. */
"use client";

import { HeaderWrapper as Header } from "@/components/header-wrapper";
import { PublicHeader } from "@/components/public-header";
import { Sidebar } from "@/components/sidebar";
import { useSessionAccount } from "@/hooks/useAuthAddress";

export default function DocsLayout({ children }: { children: React.ReactNode }) {
    const account = useSessionAccount();

    // If logged in, show full layout with sidebar
    if (account) {
        return (
            <div className="min-h-screen">
                <Header />
                <div className="flex">
                    <Sidebar />
                    <main className="app-main flex-1 min-w-0 overflow-x-hidden p-4 sm:p-6">{children}</main>
                </div>
            </div>
        );
    }

    // If not logged in, show docs standalone (from landing page)
    return (
        <div className="min-h-screen bg-background">
            <PublicHeader />
            <main className="app-main flex-1 min-w-0 overflow-x-hidden p-4 sm:p-6">{children}</main>
        </div>
    );
}
