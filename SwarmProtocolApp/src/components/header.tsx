/** Header — Top navigation bar with org/project selectors, theme toggle, notifications, and wallet connect. */
'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTheme } from 'next-themes';
import { Sun, Moon } from 'lucide-react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { ConnectWalletButton, useWalletAccount } from "@/lib/wallet";
import { useOrg } from '@/contexts/OrgContext';
import { getProjectsByOrg, createProject, createOrganization, type Project } from '@/lib/firestore';
import GradientText from '@/components/reactbits/GradientText';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { NotificationCenter } from '@/components/notification-center';
import { useSkin, SKINS } from '@/contexts/SkinContext';
import { useSession } from '@/contexts/SessionContext';


/** Shows wallet address (truncated) when session is valid but wallet isn't connected.
 *  Falls through to full ConnectButton when wallet IS connected. */
function WalletDisplay() {
  const account = useWalletAccount();
  const { address: sessionAddress, authenticated, logout } = useSession();
  const [showMenu, setShowMenu] = useState(false);

  // Wallet connected → use the wallet button (shows address, opens account modal)
  if (account) {
    return <ConnectWalletButton />;
  }

  // Session valid but wallet not connected → show truncated address badge
  if (authenticated && sessionAddress) {
    const truncated = `${sessionAddress.slice(0, 6)}...${sessionAddress.slice(-4)}`;
    return (
      <div className="relative">
        <button
          onClick={() => setShowMenu(prev => !prev)}
          className="flex items-center gap-2 h-9 px-3 rounded-md border border-border bg-card hover:bg-accent transition-colors text-[13px] font-mono text-foreground"
          title={sessionAddress}
        >
          <span className="w-2 h-2 rounded-full bg-green-500" />
          {truncated}
        </button>
        {showMenu && (
          <div className="absolute right-0 top-full mt-1 bg-card border border-border rounded-lg shadow-lg py-1 z-50 min-w-[160px]">
            <div
              onClick={() => { setShowMenu(false); }}
              className="w-full text-left px-3 py-2 text-xs text-muted-foreground hover:bg-muted/50"
            >
              <ConnectWalletButton label="Connect Wallet" />
            </div>
            <button
              onClick={async () => { setShowMenu(false); await logout(); }}
              className="w-full text-left px-3 py-2 text-xs text-red-400 hover:bg-muted/50"
            >
              Sign Out
            </button>
          </div>
        )}
      </div>
    );
  }

  // Not authenticated → show Connect button
  return <ConnectWalletButton label="Connect" />;
}

export function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const account = useWalletAccount();
  const isConnected = !!account;
  const { theme, setTheme } = useTheme();
  const { skin } = useSkin();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const { currentOrg, organizations, selectOrg, refreshOrgs } = useOrg();
  const [projects, setProjects] = useState<Project[]>([]);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [showCreateOrg, setShowCreateOrg] = useState(false);
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgDescription, setNewOrgDescription] = useState('');
  const [creatingOrg, setCreatingOrg] = useState(false);

  const projectMatch = pathname.match(/\/agent-guilds\/([^/]+)/);
  const currentProjectId = projectMatch?.[1] || '';

  const fetchProjects = useCallback(async () => {
    if (!currentOrg) { setProjects([]); return; }
    try {
      const res = await getProjectsByOrg(currentOrg.id);
      setProjects(res);
    } catch { setProjects([]); }
  }, [currentOrg]);

  useEffect(() => { fetchProjects(); }, [fetchProjects]);

  const handleCreateOrg = async () => {
    if (!newOrgName.trim() || !account?.address) return;
    setCreatingOrg(true);
    try {
      const id = await createOrganization({
        name: newOrgName.trim(),
        description: newOrgDescription.trim() || '',
        ownerAddress: account.address,
        members: [account.address],
        createdAt: null,
      });
      setNewOrgName('');
      setNewOrgDescription('');
      setShowCreateOrg(false);
      await refreshOrgs();
      selectOrg(id);
    } catch (err) {
      console.error('Failed to create org:', err);
    } finally {
      setCreatingOrg(false);
    }
  };

  const handleCreateProject = async () => {
    if (!newProjectName.trim() || !currentOrg) return;
    setCreatingProject(true);
    try {
      const id = await createProject({
        name: newProjectName.trim(),
        description: '',
        orgId: currentOrg.id,
        status: 'active',
        agentIds: [],
        createdAt: null,
      });
      setNewProjectName('');
      setShowCreateProject(false);
      await fetchProjects();
      router.push(`/agent-guilds/${id}`);
    } catch (err) {
      console.error('Failed to create project:', err);
    } finally {
      setCreatingProject(false);
    }
  };

  return (
    <>
      <header className="sticky top-0 z-50 w-full border-b border-border bg-background">
        <div className="flex h-14 items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-4">
            <Link href="/" className="flex items-center gap-2">
              <Image src="/logo.png" alt="Swarm Protocol Logo" width={26} height={26} />
              {skin === "classic" ? (
                <span className="hidden font-display text-base font-semibold tracking-tight text-foreground sm:inline">Swarm Protocol</span>
              ) : (
                <GradientText colors={SKINS.find(s => s.id === skin)?.colors ?? ['#7221FA', '#5B8FFD', '#27A0FD']} animationSpeed={4} className="text-lg font-bold text-glow-gold">Swarm Protocol</GradientText>
              )}
            </Link>
          </div>
          <div className="flex items-center gap-2">
            {isConnected && <NotificationCenter />}
            {isConnected && currentOrg && organizations.length > 0 && (
              <>
                {currentOrg.logoUrl && (
                  <img src={currentOrg.logoUrl} alt="" className="w-6 h-6 rounded object-cover" />
                )}
                <select
                  className="h-9 min-w-0 max-w-[110px] rounded-md border border-border bg-card px-2 text-sm text-foreground sm:max-w-[160px]"
                  value={currentOrg.id}
                  onChange={(e) => {
                    if (e.target.value === '__create_org__') {
                      setShowCreateOrg(true);
                      e.target.value = currentOrg.id;
                    } else {
                      selectOrg(e.target.value);
                    }
                  }}
                  title="Switch Organization"
                >
                  {organizations.map(org => (
                    <option key={org.id} value={org.id}>{org.name}</option>
                  ))}
                  <option value="__create_org__">+ New Org</option>
                </select>
                <span className="text-muted-foreground text-sm">/</span>
                <select
                  className="h-9 min-w-0 max-w-[110px] rounded-md border border-border bg-card px-2 text-sm text-foreground sm:max-w-[160px]"
                  value={currentProjectId}
                  onChange={(e) => {
                    if (e.target.value === '__create__') {
                      setShowCreateProject(true);
                      e.target.value = currentProjectId;
                    } else if (e.target.value) {
                      router.push(`/agent-guilds/${e.target.value}`);
                    }
                  }}
                  title="Switch Project"
                >
                  <option value="">Select project...</option>
                  {projects.map(proj => (
                    <option key={proj.id} value={proj.id}>{proj.name}</option>
                  ))}
                  <option value="__create__">+ Project</option>
                </select>
              </>
            )}
            {mounted && (
              <button
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
                title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            )}
            <WalletDisplay />
          </div>
        </div>
      </header>
      <Dialog open={showCreateProject} onOpenChange={setShowCreateProject}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle>Create New Project</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <Input
              placeholder="Project name"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleCreateProject(); }}
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreateProject(false)}>Cancel</Button>
              <Button
                onClick={handleCreateProject}
                disabled={!newProjectName.trim() || creatingProject}
                className="bg-amber-500 hover:bg-amber-600 text-white"
              >
                {creatingProject ? 'Creating...' : 'Create Project'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={showCreateOrg} onOpenChange={setShowCreateOrg}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle>Create New Organization</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <Input
              placeholder="Organization name"
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleCreateOrg(); }}
              autoFocus
            />
            <Input
              placeholder="Description (optional)"
              value={newOrgDescription}
              onChange={(e) => setNewOrgDescription(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleCreateOrg(); }}
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreateOrg(false)}>Cancel</Button>
              <Button
                onClick={handleCreateOrg}
                disabled={!newOrgName.trim() || creatingOrg}
                className="bg-amber-500 hover:bg-amber-600 text-white"
              >
                {creatingOrg ? 'Creating...' : 'Create Organization'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
