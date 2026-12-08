import { useState, type FormEvent } from 'react';
import { api, setToken } from '../api/client';
import { useAuth } from '../api/hooks';

export function SetupPage() {
  const { refresh } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '', workspaceName: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const res = await api<{ token: string }>('/api/setup', {
        method: 'POST',
        body: { ...form, orgName: 'Local' },
      });
      setToken(res.token);
      await refresh();
    } catch (e2) {
      setErr((e2 as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <form className="panel auth-card" onSubmit={submit}>
        <div className="brand">Kraeon</div>
        <div className="sub">Set up your local workspace. Everything stays on this machine.</div>
        <div className="field">
          <label htmlFor="s-name">Your name</label>
          <input
            id="s-name"
            className="input"
            required
            autoFocus
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="s-email">Email</label>
          <input
            id="s-email"
            className="input"
            type="email"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="s-pass">Password (8+ characters)</label>
          <input
            id="s-pass"
            className="input"
            type="password"
            required
            minLength={8}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="s-ws">Workspace name</label>
          <input
            id="s-ws"
            className="input"
            placeholder="Default workspace"
            value={form.workspaceName}
            onChange={(e) => setForm({ ...form, workspaceName: e.target.value })}
          />
        </div>
        {err && <div className="error-box" style={{ padding: '8px 0' }}>{err}</div>}
        <button className="btn primary" style={{ width: '100%' }} disabled={busy}>
          {busy ? 'Creating…' : 'Create account'}
        </button>
      </form>
    </div>
  );
}

// Team build opening a profile that was created by the Solo edition: the
// account has no password yet, so this claims it (name/email/password) before
// sign-in is possible. Guides and workspaces are kept.
export function SetPasswordPage() {
  const { refresh } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const res = await api<{ token: string }>('/api/setup/claim', {
        method: 'POST',
        body: form,
      });
      setToken(res.token);
      await refresh();
    } catch (e2) {
      setErr((e2 as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <form className="panel auth-card" onSubmit={submit}>
        <div className="brand">Kraeon</div>
        <div className="sub">Set a password</div>
        <p style={{ color: 'var(--ink-2)', fontSize: 13, margin: '0 0 12px' }}>
          This copy of Kraeon was used without sign-in. Set your name, email and password to
          continue — your guides are kept.
        </p>
        <div className="field">
          <label htmlFor="c-name">Your name</label>
          <input
            id="c-name"
            className="input"
            required
            autoFocus
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="c-email">Email</label>
          <input
            id="c-email"
            className="input"
            type="email"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="c-pass">Password (8+ characters)</label>
          <input
            id="c-pass"
            className="input"
            type="password"
            required
            minLength={8}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </div>
        {err && <div className="error-box" style={{ padding: '8px 0' }}>{err}</div>}
        <button className="btn primary" style={{ width: '100%' }} disabled={busy}>
          {busy ? 'Saving…' : 'Set password'}
        </button>
      </form>
    </div>
  );
}
