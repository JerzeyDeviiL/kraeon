import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { api, apiUrl } from '../api/client';
import { useAuth } from '../api/hooks';
import { TeamModePanel, ApiTokensPanel, WebhooksPanel, MembersPanel, IntegrationsPanel } from '../components/SettingsSharing';
import { SecurityPanel } from '../components/SecurityPanel';
import { useTheme } from '../lib/theme';

interface Pin {
  id: string;
  guide_id: string;
  page_url: string;
  guide_title: string;
}

function PinsPanel() {
  const [pins, setPins] = useState<Pin[]>([]);
  const load = () => api<{ pins: Pin[] }>('/api/pins').then((r) => setPins(r.pins)).catch(() => undefined);
  useEffect(() => {
    void load();
  }, []);
  const del = async (id: string) => {
    await api(`/api/pins/${id}`, { method: 'DELETE' });
    void load();
  };
  return (
    <div className="panel">
      <h3 style={{ marginBottom: 8 }}>Pins — guides on websites</h3>
      <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 0 }}>
        Pinned guides appear in the browser extension on matching pages. Pin a guide from its Share
        dialog ("Pin to website"). URL patterns support <code className="mono">*</code> wildcards.
      </p>
      {pins.length === 0 && <p style={{ color: 'var(--ink-2)', fontSize: 13 }}>No pins yet.</p>}
      {pins.map((p) => (
        <div className="kv" key={p.id}>
          <span className="k">
            <a href={`#/guides/${p.guide_id}`}>{p.guide_title}</a>
          </span>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <code className="mono" style={{ fontSize: 12 }}>{p.page_url}</code>
            <button className="btn" onClick={() => void del(p.id)}>Remove</button>
          </span>
        </div>
      ))}
    </div>
  );
}

export function SettingsPage() {
  const { section } = useParams<{ section: string }>();
  const { user, workspace, edition } = useAuth();
  const solo = edition === 'solo';
  const isOrgAdmin = user?.org_role === 'owner' || user?.org_role === 'admin';
  const [theme, setTheme] = useTheme();
  const [settings, setSettings] = useState<Record<string, string> | null>(null);
  const [appVersion, setAppVersion] = useState('');
  const [versions, setVersions] = useState<{ electron: string; node: string; chrome: string } | null>(
    null,
  );
  const port = settings?.['server.port'] ?? '47821';

  useEffect(() => {
    api<{ settings: Record<string, string>; appVersion?: string }>('/api/settings')
      .then((r) => { setSettings(r.settings); setAppVersion(r.appVersion ?? ''); })
      .catch(() => setSettings({}));
    if (window.kraeon) void window.kraeon.versions().then(setVersions);
  }, []);

  const set = async (key: string, value: string) => {
    const res = await api<{ settings: Record<string, string> }>('/api/settings', {
      method: 'PUT',
      body: { [key]: value },
    });
    setSettings(res.settings);
  };

  const toggle = async (key: string, value: boolean) => {
    const res = await api<{ settings: Record<string, string> }>('/api/settings', {
      method: 'PUT',
      body: { [key]: value ? '1' : '0' },
    });
    setSettings(res.settings);
  };

  if (settings === null)
    return (
      <div className="page">
        <div className="page-head"><h1>Settings</h1></div>
        <div className="panel"><div className="skeleton" /><div className="skeleton" /></div>
      </div>
    );

  const sections: { key: string; label: string; body: ReactNode }[] = [
    {
      key: 'account',
      label: 'Account',
      body: (
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Account</h3>
          <div className="kv"><span className="k">Name</span><span>{user?.name}</span></div>
          <div className="kv"><span className="k">Email</span><span>{user?.email}</span></div>
          {!solo && <div className="kv"><span className="k">Organization role</span><span>{user?.org_role}</span></div>}
          <div className="kv">
            <span className="k">Local server</span>
            <span className="mono">http://127.0.0.1:{port}</span>
          </div>
          <div className="kv">
            <span className="k">Environment</span>
            <span>{window.kraeon ? `Electron ${versions?.electron ?? ''}` : 'Browser (Team mode)'}</span>
          </div>
          {versions && (
            <div className="kv"><span className="k">Bundled Node</span><span className="mono">{versions.node}</span></div>
          )}
        </div>
      ),
    },
    {
      key: 'appearance',
      label: 'Appearance',
      body: (
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Appearance</h3>
          <div className="kv">
            <span className="k">Theme</span>
            <select
              className="input"
              style={{ width: 140 }}
              value={theme}
              onChange={(e) => setTheme(e.target.value === 'light' ? 'light' : 'dark')}
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
            Applies immediately and is remembered on this device.
          </p>
        </div>
      ),
    },
    {
      key: 'workspace',
      label: solo ? 'Workspace' : 'Workspace & Members',
      body: (
        <>
          <div className="panel">
            <h3 style={{ marginBottom: 8 }}>Workspace</h3>
            <div className="kv"><span className="k">Name</span><span>{workspace?.name}</span></div>
            {!solo && (user?.org_role === 'owner' || user?.org_role === 'admin') && (
              <p style={{ marginTop: 10 }}><a className="btn" href="#/org" style={{ textDecoration: 'none' }}>Organization admin</a></p>
            )}
          </div>
          {!solo && workspace && <MembersPanel workspaceId={workspace.id} />}
        </>
      ),
    },
    {
      key: 'capture',
      label: 'Capture',
      body: (
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Capture</h3>
          <fieldset disabled={!isOrgAdmin} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="kv">
            <span className="k">Auto-zoom captured screenshots by default</span>
            <input type="checkbox" checked={settings['capture.autoZoom'] !== '0'} onChange={(e) => void toggle('capture.autoZoom', e.target.checked)} />
          </div>
          <div className="kv">
            <span className="k">Auto-blur sensitive data on capture</span>
            <input type="checkbox" checked={settings['capture.autoBlurPii'] !== '0'} onChange={(e) => void toggle('capture.autoBlurPii', e.target.checked)} />
          </div>
          <div className="kv">
            <span className="k">Include typed text in desktop captures</span>
            <input type="checkbox" checked={settings['capture.desktopIncludeText'] === '1'} onChange={(e) => void toggle('capture.desktopIncludeText', e.target.checked)} />
          </div>
          </fieldset>
          {!isOrgAdmin && <p className="muted" style={{ fontSize: 12 }}>Only organization admins can change these settings.</p>}
          <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 10 }}>
            Typed text stays off by default — desktop captures then record only "Type text in
            &lt;window&gt;" with no characters.
          </p>
        </div>
      ),
    },
    {
      key: 'exports',
      label: 'Exports',
      body: (
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Export</h3>
          <fieldset disabled={!isOrgAdmin} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="kv">
            <span className="k">PDF page size</span>
            <select className="input" style={{ width: 120 }} value={settings['export.pdfPageSize'] ?? 'A4'} onChange={(e) => void set('export.pdfPageSize', e.target.value)}>
              <option value="A4">A4</option>
              <option value="Letter">Letter</option>
            </select>
          </div>
          <div className="kv">
            <span className="k">GIF seconds per step</span>
            <input className="input" type="number" min={0.5} step={0.5} style={{ width: 70 }} value={settings['export.gifSecs'] ?? '3'} onChange={(e) => void set('export.gifSecs', e.target.value)} />
          </div>
          <div className="kv">
            <span className="k">Video seconds per step</span>
            <input className="input" type="number" min={0.5} step={0.5} style={{ width: 70 }} value={settings['export.videoSecs'] ?? '4'} onChange={(e) => void set('export.videoSecs', e.target.value)} />
          </div>
          </fieldset>
          {!isOrgAdmin && <p className="muted" style={{ fontSize: 12 }}>Only organization admins can change these settings.</p>}
        </div>
      ),
    },
    {
      key: 'sharing',
      label: solo ? 'Sharing' : 'Sharing & Team',
      body: (
        <>
          {!solo && <TeamModePanel settings={settings} set={set} readOnly={!isOrgAdmin} />}
          <PinsPanel />
        </>
      ),
    },
    {
      key: 'api',
      label: 'API & Webhooks',
      body: (
        <>
          <ApiTokensPanel />
          {workspace && <WebhooksPanel workspaceId={workspace.id} />}
        </>
      ),
    },
    {
      key: 'integrations',
      label: 'Integrations',
      body: <IntegrationsPanel />,
    },
    {
      key: 'security',
      label: 'Security & SSO',
      body: <SecurityPanel settings={settings} set={set} orgRole={user?.org_role} />,
    },
    {
      key: 'privacy',
      label: solo ? 'Privacy' : 'Privacy & Audit',
      body: (
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Privacy &amp; compliance</h3>
          <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 0 }}>
            Where your data lives, what leaves this machine, and the controls provided.
          </p>
          <a className="btn" href="#/privacy" style={{ textDecoration: 'none', display: 'inline-block' }}>Open Privacy &amp; Compliance</a>
          {!solo && (user?.org_role === 'owner' || user?.org_role === 'admin') && (
            <a className="btn" href="#/audit" style={{ textDecoration: 'none', display: 'inline-block', marginLeft: 8 }}>Audit log</a>
          )}
        </div>
      ),
    },
    {
      key: 'about',
      label: 'About',
      body: (
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>About Kraeon</h3>
          <div className="kv"><span className="k">App</span><span>Kraeon</span></div>
          <div className="kv"><span className="k">Edition</span><span>{solo ? 'Single user' : 'Team'}</span></div>
          <div className="kv"><span className="k">Version</span><span className="mono">{appVersion || '0.1.0'}</span></div>
          <div className="kv"><span className="k">Copyright</span><span>Copyright (C) 2026 Wolfloop Technology</span></div>
          <p style={{ color: 'var(--ink-2)', fontSize: 13 }}>
            Licensed under the GNU Affero General Public License v3.0 or later. You're free to use,
            share, and modify Kraeon. If you distribute or host a modified version, you must share
            its source code under the same license.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            {(['license', 'notices', 'trademarks'] as const).map((doc) => (
              <button key={doc} className="btn small"
                onClick={() => void apiUrl(`/legal/${doc}`).then((u) => window.open(u, '_blank'))}>
                {doc === 'license' ? 'License' : doc === 'notices' ? 'Third-party notices' : 'Trademarks'}
              </button>
            ))}
          </div>
          <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 14 }}>
            Source code is available from Wolfloop Technology on request.
          </p>
        </div>
      ),
    },
  ];

  // Solo drops the Security & SSO section; a stale ?section= falls back to account.
  const navSections = solo ? sections.filter((s2) => s2.key !== 'security') : sections;
  const active = navSections.some((s2) => s2.key === section) ? section! : 'account';
  return (
    <div className="page">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav">
          {navSections.map((s2) => (
            <NavLink key={s2.key} to={`/settings/${s2.key}`} className={s2.key === active ? 'on' : ''}>
              {s2.label}
            </NavLink>
          ))}
        </nav>
        <div className="settings-content">{navSections.find((s2) => s2.key === active)?.body}</div>
      </div>
    </div>
  );
}
