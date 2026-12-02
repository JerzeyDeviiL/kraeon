import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Guide } from '../../../shared/types';
import { api } from '../api/client';
import { useAuth } from '../api/hooks';
import { Dialog } from './Dialog';

// Shared "New guide" flow: title dialog -> POST /api/guides -> open editor.
// Used by the rail button and the Guides page header.
export function NewGuideDialog({ onClose }: { onClose: () => void }) {
  const { workspace } = useAuth();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const create = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!workspace || !title.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      const res = await api<{ guide: Guide }>('/api/guides', {
        method: 'POST',
        body: { workspaceId: workspace.id, title: title.trim() },
      });
      navigate(`/guides/${res.guide.id}/edit`);
    } catch (e2) {
      setErr((e2 as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="New guide"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!title.trim() || busy} onClick={() => void create()}>
            {busy ? 'Creating…' : 'Create'}
          </button>
        </>
      }
    >
      <form onSubmit={(e) => void create(e)}>
        <div className="field">
          <label htmlFor="g-title">Title</label>
          <input
            id="g-title"
            className="input"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        {err && <div className="error-box" style={{ padding: 8 }}>{err}</div>}
      </form>
    </Dialog>
  );
}
