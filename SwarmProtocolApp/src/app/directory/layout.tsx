/** Directory Layout — same dual mode as /docs: sidebar when logged in, standalone header for visitors. */
"use client";

import { HeaderWrapper as Header } from "@/components/header-wrapper";
import { PublicHeader } from "@/components/public-header";
import { Sidebar } from "@/components/sidebar";
import { useSessionAccount } from "@/hooks/useAuthAddress";

export default function DirectoryLayout({ children }: { children: React.ReactNode }) {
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

    // Signed-out visitors get a standalone page — the directory is public.
    return (
        <div className="min-h-screen bg-background">
            <PublicHeader />
            <main className="app-main flex-1 min-w-0 overflow-x-hidden p-4 sm:p-6">{children}</main>
        </div>
    );
}
