import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Me, User, Workspace } from '../../../shared/types';
import type { Edition } from '../../../shared/edition';
import { api, setToken } from './client';

interface AuthState {
  loading: boolean;
  needsSetup: boolean | null;
  needsPassword: boolean;
  edition: Edition;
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
  const [needsPassword, setNeedsPassword] = useState(false);
  const [edition, setEdition] = useState<Edition>('team');
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspace, setWorkspaceState] = useState<Workspace | null>(null);

  const setWorkspace = useCallback((w: Workspace) => {
    localStorage.setItem(WS_KEY, w.id);
    setWorkspaceState(w);
  }, []);

  const applyMe = useCallback((me: Me) => {
    setUser(me.user);
    setWorkspaces(me.workspaces);
    const saved = localStorage.getItem(WS_KEY);
    setWorkspaceState(me.workspaces.find((w) => w.id === saved) ?? me.workspaces[0] ?? null);
  }, []);

  const refresh = useCallback(async () => {
    const setup = await api<{ needsSetup: boolean; edition?: Edition; needsPassword?: boolean }>(
      '/api/setup',
    );
    const ed: Edition = setup.edition ?? 'team';
    setEdition(ed);
    setNeedsPassword(!!setup.needsPassword);
    setNeedsSetup(setup.needsSetup);
    if (setup.needsSetup) {
      setUser(null);
      return;
    }
    try {
      applyMe(await api<Me>('/api/me'));
    } catch {
      // Solo has no login: mint a session over IPC and retry once.
      if (ed === 'solo' && window.kraeon?.soloSession) {
        try {
          setToken(await window.kraeon.soloSession());
          applyMe(await api<Me>('/api/me'));
          return;
        } catch {
          /* fall through to signed-out state */
        }
      }
      setUser(null);
    }
  }, [applyMe]);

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

  return {
    loading,
    needsSetup,
    needsPassword,
    edition,
    user,
    workspaces,
    workspace,
    setWorkspace,
    refresh,
    logout,
  };
}

export { AuthCtx };
