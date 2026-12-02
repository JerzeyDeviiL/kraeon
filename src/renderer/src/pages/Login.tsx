import { useEffect, useState, type FormEvent } from 'react';
import { api, apiUrl, setToken } from '../api/client';
import { useAuth } from '../api/hooks';

export function LoginPage() {
  const { refresh } = useAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sso, setSso] = useState<{ google: boolean; saml: boolean }>({ google: false, saml: false });

  useEffect(() => {
    api<{ google: boolean; saml: boolean }>('/api/auth/sso').then(setSso).catch(() => undefined);
  }, []);

  const ssoGo = async (path: string) => {
    location.href = await apiUrl(path);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const res = await api<{ token: string }>('/api/auth/login', { method: 'POST', body: form });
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
        <div className="sub">Sign in to your local account.</div>
        <div className="field">
          <label htmlFor="l-email">Email</label>
          <input
            id="l-email"
            className="input"
            type="email"
            required
            autoFocus
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="l-pass">Password</label>
          <input
            id="l-pass"
            className="input"
            type="password"
            required
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </div>
        {err && <div className="error-box" style={{ padding: '8px 0' }}>{err}</div>}
        <button className="btn primary" style={{ width: '100%' }} disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {(sso.google || sso.saml) && (
          <div style={{ marginTop: 12, borderTop: '1px solid var(--hairline, #ddd)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {sso.google && (
              <button type="button" className="btn" onClick={() => void ssoGo('/api/auth/google/start')}>
                Sign in with Google
              </button>
            )}
            {sso.saml && (
              <button type="button" className="btn" onClick={() => void ssoGo('/api/auth/saml/start')}>
                Sign in with SSO
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
