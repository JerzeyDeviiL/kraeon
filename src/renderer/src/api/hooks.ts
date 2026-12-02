import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Me, User, Workspace } from '../../../shared/types';
import { api, setToken } from './client';

interface AuthState {
  loading: boolean;
  needsSetup: boolean | null;
  user: User | null;
  workspaces: Workspace[];
  workspace: Workspace | null;
  setWorkspace: (w: Workspace) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthCtx = createContext<AuthState>(null as unknown as AuthState);
export const useAuth = (): AuthState => useContext(AuthCtx);

const WS_KEY = 'kraeon.workspaceId';

export function useAuthProvider(): AuthState {
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspace, setWorkspaceState] = useState<Workspace | null>(null);

  const setWorkspace = useCallback((w: Workspace) => {
    localStorage.setItem(WS_KEY, w.id);
    setWorkspaceState(w);
  }, []);

  const refresh = useCallback(async () => {
    const setup = await api<{ needsSetup: boolean }>('/api/setup');
    setNeedsSetup(setup.needsSetup);
    if (setup.needsSetup) {
      setUser(null);
      return;
    }
    try {
      const me = await api<Me>('/api/me');
      setUser(me.user);
      setWorkspaces(me.workspaces);
      const saved = localStorage.getItem(WS_KEY);
      setWorkspaceState(me.workspaces.find((w) => w.id === saved) ?? me.workspaces[0] ?? null);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    refresh()
      .catch(() => setNeedsSetup(null))
      .finally(() => setLoading(false));
  }, [refresh]);

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } finally {
      setToken(null);
      setUser(null);
      setWorkspaceState(null);
    }
  }, []);

  return { loading, needsSetup, user, workspaces, workspace, setWorkspace, refresh, logout };
}

export { AuthCtx };
