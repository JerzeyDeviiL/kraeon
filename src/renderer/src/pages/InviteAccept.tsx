import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../api/hooks';

export function InviteAcceptPage() {
  const { token } = useParams();
  const nav = useNavigate();
  const { user, refresh } = useAuth();
  const [info, setInfo] = useState<{ workspace_name: string; role: string } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '' });

  useEffect(() => {
    api<{ workspace_name: string; role: string }>(`/api/invites/${token}/info`)
      .then(setInfo)
      .catch((e) => setErr(e instanceof Error ? e.message : 'Invite invalid'));
  }, [token]);

  const accept = async () => {
    setBusy(true);
    setErr('');
    try {
      await api(`/api/invites/${token}/accept`, {
        method: 'POST',
        body: user ? {} : form,
      });
      await refresh?.();
      nav('/guides');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not accept invite');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 460, margin: '60px auto' }}>
      <div className="panel" style={{ padding: 24 }}>
        <h1 style={{ marginTop: 0, fontSize: 22 }}>Join a workspace</h1>
        {err && <div className="error-box">{err}</div>}
        {!info ? (
          !err && <p className="muted">Checking invite…</p>
        ) : (
          <>
            <p>
              You've been invited to <strong>{info.workspace_name}</strong> as <strong>{info.role}</strong>.
            </p>
            {!user && (
              <>
                <label className="field"><span>Name</span>
                  <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
                <label className="field"><span>Email</span>
                  <input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
                <label className="field"><span>Password</span>
                  <input className="input" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
              </>
            )}
            <button className="btn primary" disabled={busy} onClick={() => void accept()}>
              {user ? `Join as ${user.name}` : 'Create account & join'}
            </button>
            {!user && (
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                Already have an account? Sign in first, then reopen this link.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
