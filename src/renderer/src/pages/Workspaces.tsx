import { useCallback, useEffect, useState } from 'react';
import type { WorkspaceMember } from '../../../shared/types';
import { api } from '../api/client';
import { useAuth } from '../api/hooks';

export function WorkspacesPage() {
  const { workspace, refresh } = useAuth();
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  const [err, setErr] = useState('');
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState(false);

  const load = useCallback(async () => {
    if (!workspace) return;
    setName(workspace.name);
    try {
      const res = await api<{ members: WorkspaceMember[] }>(
        `/api/workspaces/${workspace.id}/members`,
      );
      setMembers(res.members);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const rename = async () => {
    await api(`/api/workspaces/${workspace!.id}`, { method: 'PATCH', body: { name } });
    setRenaming(false);
    await refresh();
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Workspaces</h1>
      </div>
      <div className="settings-grid">
        <div className="panel">
          <h3 style={{ marginBottom: 10 }}>Current workspace</h3>
          {renaming ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
              <button className="btn primary" disabled={!name.trim()} onClick={() => void rename()}>
                Save
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <strong>{workspace?.name}</strong>
              <button className="btn small" onClick={() => setRenaming(true)}>
                Rename
              </button>
            </div>
          )}
          <p style={{ color: 'var(--ink-2)', fontSize: 13 }}>
            Switch or create workspaces from the rail menu. Invites arrive in phase 5.
          </p>
        </div>
        <div className="panel flush">
          <h3 style={{ margin: '18px 0 6px', padding: '0 14px' }}>Members</h3>
          {err && <div className="error-box">Could not load members: {err}</div>}
          {members === null && !err && <div className="skeleton" />}
          {members !== null && (
            <table className="list">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.user_id} style={{ cursor: 'default' }}>
                    <td>{m.name}</td>
                    <td>{m.email}</td>
                    <td>
                      <span className="badge draft">{m.role}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
