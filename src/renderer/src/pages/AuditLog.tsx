import { useEffect, useState } from 'react';
import { api, apiUrl, getToken } from '../api/client';

interface Entry {
  id: string;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  entity: string | null;
  entity_id: string | null;
  data_json: string;
  created_at: string;
}

export function AuditLogPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [f, setF] = useState({ actor: '', action: '', from: '', to: '' });
  const [page, setPage] = useState(0);
  const [err, setErr] = useState('');

  const load = async (p = page) => {
    const q = new URLSearchParams({ page: String(p) });
    for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
    try {
      const r = await api<{ entries: Entry[] }>(`/api/org/audit?${q}`);
      setEntries(r.entries);
      setErr('');
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportCsv = async () => {
    const q = new URLSearchParams({ format: 'csv' });
    for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
    const res = await fetch(`${await apiUrl('/api/org/audit')}?${q}`, {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'audit.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Audit log</h1>
        <button className="btn" onClick={() => void exportCsv()}>Export CSV</button>
      </div>
      {err && <div className="error-box">{err}</div>}
      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="row" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input className="input" style={{ width: 180 }} placeholder="Actor (email)" value={f.actor} onChange={(e) => setF({ ...f, actor: e.target.value })} />
          <input className="input" style={{ width: 160 }} placeholder="Action contains…" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} />
          <input className="input" style={{ width: 150 }} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
          <input className="input" style={{ width: 150 }} type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
          <button className="btn primary" onClick={() => { setPage(0); void load(0); }}>Filter</button>
        </div>
      </div>
      <table className="table">
        <thead>
          <tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th></tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td className="mono" style={{ whiteSpace: 'nowrap' }}>{e.created_at.replace('T', ' ').slice(0, 19)}</td>
              <td>{e.actor_email ?? e.actor_id ?? '—'}</td>
              <td className="mono">{e.action}</td>
              <td className="mono" style={{ fontSize: 12 }}>{e.entity}{e.entity_id ? ` · ${e.entity_id.slice(0, 8)}` : ''}</td>
              <td style={{ fontSize: 12, color: 'var(--ink-2)' }}>{e.data_json && e.data_json !== '{}' ? e.data_json : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 12, display: 'flex', gap: 8 }}>
        <button className="btn" disabled={page === 0} onClick={() => { setPage(page - 1); void load(page - 1); }}>← Newer</button>
        <button className="btn" disabled={entries.length < 200} onClick={() => { setPage(page + 1); void load(page + 1); }}>Older →</button>
      </div>
    </div>
  );
}
