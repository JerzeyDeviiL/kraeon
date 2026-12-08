import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  LogOut,
  Plus,
  Settings as SettingsIcon,
} from 'lucide-react';
import { useAuth } from '../api/hooks';
import { api } from '../api/client';
import { useTheme } from '../lib/theme';
import { NewGuideDialog } from './NewGuideDialog';
import { Dialog } from './Dialog';

const NAV = [
  { to: '/capture', label: 'Capture', icon: Camera, tab: 'var(--tab-green)' },
  { to: '/guides', label: 'Guides', icon: BookOpen, tab: 'var(--tab-blue)' },
  { to: '/analytics', label: 'Analytics', icon: BarChart3, tab: 'var(--tab-orange)' },
  { to: '/settings', label: 'Settings', icon: SettingsIcon, tab: 'var(--tab-plum)' },
] as const;

function initials(name?: string | null): string {
  return (name ?? '?')
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

export function Rail() {
  const { user, workspaces, workspace, setWorkspace, refresh, logout, edition } = useAuth();
  const solo = edition === 'solo';
  const [theme, setTheme] = useTheme();
  const [wsOpen, setWsOpen] = useState(false);
  const [newWs, setNewWs] = useState(false);
  const [newGuide, setNewGuide] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const navigate = useNavigate();

  const create = async () => {
    try {
      const res = await api<{ workspace: { id: string; name: string; org_id: string; created_at: string } }>(
        '/api/workspaces',
        { method: 'POST', body: { name } },
      );
      await refresh();
      setWorkspace(res.workspace);
      setNewWs(false);
      setName('');
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <nav className="rail">
      <div className="brand">
        <svg className="mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="var(--rail)" />
          <circle cx="16" cy="15" r="8.5" stroke="var(--rail-ink)" strokeWidth="1.8" />
          <line x1="7.5" y1="15" x2="24.5" y2="15" stroke="var(--rail-ink)" strokeWidth="1.6" />
          <text
            x="16"
            y="18.5"
            textAnchor="middle"
            fontFamily="'Zen Kaku Gothic New', sans-serif"
            fontWeight="900"
            fontSize="9"
            fill="var(--rail-ink)"
          >
            K
          </text>
          <circle cx="24.5" cy="24" r="2.4" fill="var(--accent)" />
        </svg>
        <span className="brand-name">Kraeon</span>
      </div>

      <div className="actions">
        <button type="button" className="btn primary" onClick={() => setNewGuide(true)}>
          <Plus size={15} strokeWidth={1.5} /> New guide
        </button>
        <button type="button" className="btn btn-record" onClick={() => navigate('/capture')}>
          <span className="rec-dot" /> Record
        </button>
      </div>

      <nav className="nav-list" aria-label="Primary">
        <div className="nav-label">Workspace</div>
        {NAV.filter((n) => !solo || n.to !== '/analytics').map(({ to, label, icon: Icon, tab }) => (
          <NavLink
            key={to}
            to={to}
            style={{ ['--tab' as string]: tab }}
            className={({ isActive }) => `nav${isActive ? ' active' : ''}`}
          >
            <Icon size={16} strokeWidth={1.5} /> {label}
          </NavLink>
        ))}
      </nav>

      <div className="side-foot">
        <div className="ws-switcher">
          <button type="button" onClick={() => setWsOpen((v) => !v)} aria-expanded={wsOpen}>
            <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
              <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
              <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
              <path d="M10 6h4" /><path d="M10 10h4" /><path d="M10 14h4" /><path d="M10 18h4" />
            </svg>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {workspace?.name ?? 'No workspace'}
            </span>
            <ChevronDown className="chev" size={13} strokeWidth={1.5} />
          </button>
          {wsOpen && (
            <div className="ws-menu">
              {workspaces.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => {
                    setWorkspace(w);
                    setWsOpen(false);
                    navigate('/guides');
                  }}
                >
                  <span style={{ flex: 1 }}>{w.name}</span>
                  {w.id === workspace?.id && <Check size={14} strokeWidth={1.5} />}
                </button>
              ))}
              {!solo && (
                <button
                  type="button"
                  onClick={() => {
                    setWsOpen(false);
                    navigate('/workspaces');
                  }}
                >
                  Manage workspace
                </button>
              )}
              <button
                type="button"
                className="new-ws"
                onClick={() => {
                  setWsOpen(false);
                  setNewWs(true);
                }}
              >
                <Plus size={13} strokeWidth={1.5} style={{ verticalAlign: '-2px' }} /> New workspace
              </button>
            </div>
          )}
        </div>

        <div className="foot-row">
          <div className="me">
            <span className="avatar">{initials(user?.name)}</span>
            <span className="uname">{user?.name ?? ''}</span>
          </div>
          <div className="icon-group">
            <button
              type="button"
              className="theme-btn"
              aria-pressed={theme === 'dark'}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              <svg className="ic i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" />
                <path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
              </svg>
              <svg className="ic i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            </button>
            {!solo && (
              <button
                type="button"
                className="theme-btn"
                aria-label="Sign out"
                title={user?.name ? `Sign out (${user.name})` : 'Sign out'}
                onClick={() => void logout()}
              >
                <LogOut size={15} strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>

        <p className="local-note">Local · nothing leaves this computer</p>
      </div>

      {newGuide && <NewGuideDialog onClose={() => setNewGuide(false)} />}
      {newWs && (
        <Dialog
          title="New workspace"
          onClose={() => setNewWs(false)}
          actions={
            <>
              <button className="btn" onClick={() => setNewWs(false)}>
                Cancel
              </button>
              <button className="btn primary" disabled={!name.trim()} onClick={() => void create()}>
                Create
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="ws-name">Name</label>
            <input
              id="ws-name"
              className="input"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {err && <div className="error-box" style={{ padding: 8 }}>{err}</div>}
        </Dialog>
      )}
    </nav>
  );
}
