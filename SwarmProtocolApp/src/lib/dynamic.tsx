/** Client-only boundary for the app shell: sessions, orgs and skins all live in the browser, so nothing under it renders on the server. */
'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';

// A real component, not Fragment: next/dynamic crashes on Fragment's symbol.
const Children = ({ children }: { children?: ReactNode }) => <>{children}</>;

export const ClientOnly = dynamic(() => Promise.resolve(Children), { ssr: false });
