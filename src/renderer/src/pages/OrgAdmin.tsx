import { useEffect, useState } from 'react';
import { api } from '../api/client';

interface OrgUser {
  id: string;
  name: string;
  email: string;
  org_role: string;
  deactivated_at: string | null;
}
interface OrgWs {
  id: string;
  name: string;
  archived_at: string | null;
  created_at: string;
}

export function OrgAdminPage() {
  const [users, setUsers] = useState<OrgUser[]>([]);
  const [ws, setWs] = useState<OrgWs[]>([]);
  const [settings, setSettings] = useState<{ allowPublicLinks: boolean; workspaceCreateRole: string } | null>(null);
  const [newWs, setNewWs] = useState('');
  const [err, setErr] = useState('');

  const load = () => {
    void api<{ users: OrgUser[] }>('/api/org/users').then((r) => setUsers(r.users)).catch((e) => setErr(e.message));
    void api<{ workspaces: OrgWs[] }>('/api/org/workspaces').then((r) => setWs(r.workspaces)).catch(() => {});
    void api<{ allowPublicLinks: boolean; workspaceCreateRole: string }>('/api/org/settings').then(setSettings).catch(() => {});
  };
  useEffect(load, []);

  if (err) return <div className="page"><div className="error-box">{err}</div></div>;
  return (
    <div className="page">
      <div className="page-head"><h1>Organization admin</h1></div>

      <div className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>Settings</h3>
        {settings && (
          <>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={settings.allowPublicLinks}
                onChange={async (e) => {
                  await api('/api/org/settings', { method: 'PATCH', body: { allowPublicLinks: e.target.checked } });
                  load();
                }}
              />
              Allow public share links (anyone with the link can view — LAN/internet if port exposed)
            </label>
            <label className="field" style={{ maxWidth: 320 }}>
              <span>Who can create workspaces</span>
              <select
                className="input"
                value={settings.workspaceCreateRole}
                onChange={async (e) => {
                  await api('/api/org/settings', { method: 'PATCH', body: { workspaceCreateRole: e.target.value } });
                  load();
                }}
              >
                <option value="member">Everyone</option>
                <option value="admin">Org admins only</option>
              </select>
            </label>
          </>
        )}
      </div>

      <div className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>Users</h3>
        {users.map((u) => (
          <div key={u.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--ink-3,#eee)' }}>
            <span style={{ flex: 1 }}>
              {u.name} <span className="muted">({u.email})</span>
              {u.deactivated_at && <span className="badge" style={{ marginLeft: 6 }}>deactivated</span>}
            </span>
            <select
              className="input"
              style={{ width: 110 }}
              value={u.org_role}
              onChange={async (e) => {
                await api(`/api/org/users/${u.id}`, { method: 'PATCH', body: { org_role: e.target.value } });
                load();
              }}
            >
              <option value="owner">Owner</option>
              <option value="admin">Admin</option>
              <option value="member">Member</option>
            </select>
            <button
              className="btn small"
              onClick={async () => {
                await api(`/api/org/users/${u.id}`, { method: 'PATCH', body: { deactivated: !u.deactivated_at } });
                load();
              }}
            >
              {u.deactivated_at ? 'Reactivate' : 'Deactivate'}
            </button>
          </div>
        ))}
      </div>

      <div className="panel" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>Workspaces</h3>
        {ws.map((w) => (
          <div key={w.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--ink-3,#eee)' }}>
            <input
              className="input"
              style={{ flex: 1 }}
              defaultValue={w.name}
              onBlur={async (e) => {
                if (e.target.value !== w.name)
                  await api(`/api/org/workspaces/${w.id}`, { method: 'PATCH', body: { name: e.target.value } });
              }}
            />
            {w.archived_at && <span className="badge">archived</span>}
            <button
              className="btn small"
              onClick={async () => {
                await api(`/api/org/workspaces/${w.id}`, { method: 'PATCH', body: { archived: !w.archived_at } });
                load();
              }}
            >
              {w.archived_at ? 'Unarchive' : 'Archive'}
            </button>
          </div>
        ))}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <input className="input" placeholder="New workspace name" value={newWs} onChange={(e) => setNewWs(e.target.value)} />
          <button
            className="btn"
            onClick={async () => {
              if (!newWs.trim()) return;
              await api('/api/org/workspaces', { method: 'POST', body: { name: newWs.trim() } });
              setNewWs('');
              load();
            }}
          >
            Create
          </button>
        </div>
      </div>
    </div>
  );
}
