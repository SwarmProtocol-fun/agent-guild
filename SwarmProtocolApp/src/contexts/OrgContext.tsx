/** Organization Context — React context providing current org, project selection, and org CRUD operations. */
'use client';

import { createContext, useContext, useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useAuthAddress } from "@/hooks/useAuthAddress";
import {
  createOrganization,
  getOrganizationsByWallet,
  getAgentsByOrg,
  type Organization
} from '@/lib/firestore';

interface OrgContextValue {
  /** Currently selected organization */
  currentOrg: Organization | null;
  /** All organizations the user belongs to */
  organizations: Organization[];
  /** Whether we're still loading orgs */
  loading: boolean;
  /** Error message if any */
  error: string | null;
  /** Switch to a different org */
  selectOrg: (orgId: string) => void;
  /** Refresh the org list from Firestore */
  refreshOrgs: () => Promise<void>;
  /** Create a new organization */
  createOrg: (name: string, description?: string) => Promise<void>;
  /** Merge a partial update into currentOrg (and the matching entry in organizations)
   *  without refetching — call after a direct updateOrganization() write elsewhere
   *  so consumers of useOrg() see the change immediately. */
  patchCurrentOrg: (updates: Partial<Organization>) => void;
  /** Number of agents registered under currentOrg */
  agentCount: number;
  /** Whether the agent count for currentOrg is still loading */
  agentsLoading: boolean;
  /** Re-fetch the agent count for currentOrg (call after registering an agent) */
  refreshAgentCount: () => Promise<void>;
}

export const OrgContext = createContext<OrgContextValue>({
  currentOrg: null,
  organizations: [],
  loading: true,
  error: null,
  selectOrg: () => { },
  refreshOrgs: async () => { },
  createOrg: async () => { },
  patchCurrentOrg: () => { },
  agentCount: 0,
  agentsLoading: true,
  refreshAgentCount: async () => { },
});

export function useOrg() {
  return useContext(OrgContext);
}

const ORG_STORAGE_KEY = 'agent_guild_selected_org_id';

/** Must be longer than ProtectedRoute's AUTH_GRACE_MS, or it would redirect on empty orgs. */
const SIGNED_OUT_GRACE_MS = 6_000;

export function OrgProvider({ children }: { children: ReactNode }) {
  const address = useAuthAddress();

  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [currentOrg, setCurrentOrg] = useState<Organization | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agentCount, setAgentCount] = useState(0);
  const [agentsLoading, setAgentsLoading] = useState(true);

  // Which address we last fetched for, to avoid duplicate fetches.
  const lastFetchedAddress = useRef<string | null>(null);

  const fetchOrgs = useCallback(async (walletAddress: string) => {
    try {
      setError(null);
      const orgs = await getOrganizationsByWallet(walletAddress);
      setOrganizations(orgs);

      // Restore previously selected org
      let savedOrgId: string | null = null;
      try { savedOrgId = localStorage.getItem(ORG_STORAGE_KEY); } catch { /* private browsing */ }
      const savedOrg = orgs.find(o => o.id === savedOrgId);

      if (savedOrg) {
        setCurrentOrg(savedOrg);
      } else if (orgs.length === 1) {
        // Auto-select if only one org
        setCurrentOrg(orgs[0]);
        try { localStorage.setItem(ORG_STORAGE_KEY, orgs[0].id); } catch { /* private browsing */ }
      } else if (orgs.length > 1) {
        // Multiple orgs - select first one as default
        setCurrentOrg(orgs[0]);
        try { localStorage.setItem(ORG_STORAGE_KEY, orgs[0].id); } catch { /* private browsing */ }
      } else {
        // No orgs found
        setCurrentOrg(null);
        try { localStorage.removeItem(ORG_STORAGE_KEY); } catch { /* private browsing */ }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load organizations';
      console.error('Failed to fetch organizations:', err);
      setError(message);
    }
  }, []);

  const refreshOrgs = useCallback(async () => {
    if (!address) {
      setLoading(false);
      return;
    }

    setLoading(true);
    await fetchOrgs(address);
    setLoading(false);
  }, [address, fetchOrgs]);

  const selectOrg = useCallback((orgId: string) => {
    const org = organizations.find(o => o.id === orgId);
    if (org) {
      setCurrentOrg(org);
      try { localStorage.setItem(ORG_STORAGE_KEY, orgId); } catch { /* private browsing */ }
    }
  }, [organizations]);

  const createOrg = useCallback(async (name: string, description?: string) => {
    if (!address) {
      throw new Error('Sign in first');
    }

    try {
      setError(null);
      const orgId = await createOrganization({
        name,
        description: description || '',
        ownerAddress: address,
        members: [address], // Owner is also a member
        createdAt: new Date(),
      });

      // Refresh orgs to get the new one
      lastFetchedAddress.current = null; // Force re-fetch
      await refreshOrgs();

      // Auto-select the new org
      const newOrg = organizations.find(o => o.id === orgId) ||
        (await getOrganizationsByWallet(address)).find(o => o.id === orgId);

      if (newOrg) {
        setCurrentOrg(newOrg);
        try { localStorage.setItem(ORG_STORAGE_KEY, orgId); } catch { /* private browsing */ }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to create organization';
      console.error('Failed to create organization:', err);
      setError(message);
      throw err;
    }
  }, [address, refreshOrgs, organizations]);

  const patchCurrentOrg = useCallback((updates: Partial<Organization>) => {
    setCurrentOrg(prev => (prev ? { ...prev, ...updates } : prev));
    setOrganizations(prev => prev.map(o => (o.id === currentOrg?.id ? { ...o, ...updates } : o)));
  }, [currentOrg?.id]);

  const refreshAgentCount = useCallback(async () => {
    if (!currentOrg) {
      setAgentCount(0);
      setAgentsLoading(false);
      return;
    }

    setAgentsLoading(true);
    try {
      const agents = await getAgentsByOrg(currentOrg.id);
      setAgentCount(agents.length);
    } catch (err) {
      console.error('Failed to fetch agent count:', err);
    } finally {
      setAgentsLoading(false);
    }
  }, [currentOrg]);

  // Keep agent count in sync with the selected org — onboarding gates on
  // this to require a first agent registration before entering the app.
  useEffect(() => {
    refreshAgentCount();
  }, [currentOrg?.id, refreshAgentCount]);

  // Load orgs once signed in; only re-fetch when the account changes.
  useEffect(() => {
    if (address) {
      if (address !== lastFetchedAddress.current) {
        lastFetchedAddress.current = address;
        refreshOrgs();
      }
      return;
    }
    // Signed out, or the session check hasn't answered yet: clear after a
    // grace period so a slow check doesn't look like "no orgs".
    lastFetchedAddress.current = null;
    const timer = setTimeout(() => {
      setOrganizations([]);
      setCurrentOrg(null);
      setLoading(false);
    }, SIGNED_OUT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [address, refreshOrgs]);

  return (
    <OrgContext.Provider value={{
      currentOrg,
      organizations,
      loading,
      error,
      selectOrg,
      refreshOrgs,
      createOrg,
      patchCurrentOrg,
      agentCount,
      agentsLoading,
      refreshAgentCount,
    }}>
      {children}
    </OrgContext.Provider>
  );
}