import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, Plus, Trash2 } from 'lucide-react';
import type { Guide, GuideStatus } from '../../../shared/types';
import { api } from '../api/client';
import { useAuth } from '../api/hooks';
import { Dialog } from '../components/Dialog';
import { NewGuideDialog } from '../components/NewGuideDialog';

export function GuidesPage() {
  const { workspace } = useAuth();
  const navigate = useNavigate();
  const [guides, setGuides] = useState<Guide[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | GuideStatus>('');
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Guide | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    if (!workspace) return;
    try {
      const params = new URLSearchParams({ workspace_id: workspace.id });
      if (q) params.set('q', q);
      if (status) params.set('status', status);
      const res = await api<{ guides: Guide[] }>(`/api/guides?${params}`);
      setGuides(res.guides);
      setErr('');
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [workspace, q, status]);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(), 200);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  const duplicate = async (e: MouseEvent, g: Guide) => {
    e.stopPropagation();
    await api(`/api/guides/${g.id}/duplicate`, { method: 'POST' });
    void load();
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    await api(`/api/guides/${deleting.id}`, { method: 'DELETE' });
    setDeleting(null);
    void load();
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Guides</h1>
        <span className="page-sub">{workspace?.name}</span>
        <span style={{ flex: 1 }} />
        <button className="btn primary" onClick={() => setCreating(true)}>
          <Plus size={15} strokeWidth={1.5} /> New guide
        </button>
      </div>

      <div className="filters">
        <input
          className="input"
          placeholder="Search by title"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search guides"
        />
        <select
          className="input"
          value={status}
          onChange={(e) => setStatus(e.target.value as '' | GuideStatus)}
          aria-label="Filter by status"
        >
          <option value="">All statuses</option>
          <option value="draft">Draft</option>
          <option value="published">Published</option>
        </select>
      </div>

      {err && <div className="panel error-box">Could not load guides: {err}</div>}
      {!err && guides === null && (
        <div className="panel" style={{ padding: 14 }}>
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      )}
      {!err && guides !== null && guides.length === 0 && (
        <div className="panel empty">
          {q || status
            ? 'No guides match these filters — adjust the search or status.'
            : 'No guides yet — create your first guide to start documenting.'}
        </div>
      )}
      {!err && guides !== null && guides.length > 0 && (
        <div className="panel flush">
          <table className="list">
            <thead>
              <tr>
                <th>Title</th>
                <th>Status</th>
                <th>Steps</th>
                <th>Updated</th>
                <th>Author</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {guides.map((g) => (
                <tr key={g.id} onClick={() => navigate(`/guides/${g.id}`)}>
                  <td style={{ fontWeight: 600 }}>{g.title}</td>
                  <td>
                    <span className={`badge ${g.status}`}>{g.status}</span>
                  </td>
                  <td>{g.step_count}</td>
                  <td>{new Date(g.updated_at).toLocaleString()}</td>
                  <td>{g.author_name}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn ghost small"
                      title="Duplicate"
                      onClick={(e) => void duplicate(e, g)}
                    >
                      <Copy size={14} strokeWidth={1.5} />
                    </button>
                    <button
                      className="btn ghost small danger"
                      title="Delete"
                      onClick={() => setDeleting(g)}
                    >
                      <Trash2 size={14} strokeWidth={1.5} />
                    </button>
                    <button
                      className="btn ghost small"
                      onClick={() => navigate(`/guides/${g.id}/edit`)}
                    >
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && <NewGuideDialog onClose={() => setCreating(false)} />}

      {deleting && (
        <Dialog
          title="Delete guide"
          onClose={() => setDeleting(null)}
          actions={
            <>
              <button className="btn" onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button className="btn primary danger" onClick={() => void confirmDelete()}>
                Delete
              </button>
            </>
          }
        >
          <p>
            Delete “{deleting.title}” permanently? Its steps and structure are removed; this cannot
            be undone.
          </p>
        </Dialog>
      )}
    </div>
  );
}
