/** Header Wrapper — Client-side wrapper for the Header component enabling dynamic imports. */
'use client';

import dynamic from 'next/dynamic';

const Header = dynamic(
  () => import('./header').then(mod => ({ default: mod.Header })),
  {
    ssr: false,
    loading: () => (
      <header className="sticky top-0 z-50 w-full border-b bg-background h-14 flex items-center px-4">
        <span className="font-display text-base font-semibold tracking-tight text-foreground">Swarm Protocol</span>
      </header>
    ),
  }
);

export function HeaderWrapper() {
  return <Header />;
}
