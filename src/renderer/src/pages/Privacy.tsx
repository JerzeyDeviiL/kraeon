import { useEffect, useState } from 'react';
import { api } from '../api/client';

export function PrivacyPage() {
  const [dataDir, setDataDir] = useState('');
  const [confirmDel, setConfirmDel] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    api<{ dataDir?: string }>('/api/settings').then((r) => setDataDir(r.dataDir ?? '')).catch(() => undefined);
  }, []);

  const download = async () => {
    const data = await api<unknown>('/api/me/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'kraeon-my-data.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const selfDelete = async () => {
    setMsg('');
    try {
      await api('/api/me/delete', { method: 'POST', body: { password } });
      localStorage.clear();
      location.hash = '#/login';
      location.reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <div className="page-head"><h1>Privacy &amp; compliance</h1></div>
      <div className="panel" style={{ marginBottom: 14 }}>
        <h3 style={{ marginTop: 0 }}>Where your data lives</h3>
        <p>
          All guides, images, videos, and accounts are stored <strong>only on this computer</strong>
          {dataDir && <> at <code className="mono">{dataDir}</code></>}.
          Kraeon runs a local server — nothing leaves the machine unless you trigger it.
        </p>
        <h3>What leaves this machine</h3>
        <ul>
          <li><strong>Share links &amp; published folders</strong> — only when you create them; share links are reachable on your LAN (Team mode) or wherever you expose the port.</li>
          <li><strong>Exports &amp; integration pushes</strong> — PDF/zip downloads, Notion/Confluence pushes you initiate.</li>
          <li><strong>Webhooks</strong> — only to URLs you configure.</li>
          <li><strong>SSO sign-in</strong> — your browser talks to Google or your SAML IdP during login; they see sign-in events, not guide content.</li>
        </ul>
        <h3>Certifications</h3>
        <p>
          Kraeon itself is <strong>not</strong> SOC 2 or HIPAA certified — those certifications apply
          to organizations and their operations, not to a local desktop tool. The controls below are
          provided so your organization can meet its own requirements.
        </p>
        <h3>Controls provided</h3>
        <ul>
          <li>Roles &amp; per-guide permissions, invite-based membership</li>
          <li>Google &amp; SAML SSO, SSO enforcement, SCIM 2.0 provisioning</li>
          <li>Audit log with CSV export</li>
          <li>Data export &amp; deletion (below)</li>
          <li>Local-only storage; optional HTTPS in Team mode</li>
          <li>No IP addresses stored in analytics</li>
        </ul>
      </div>
      <div className="panel" style={{ marginBottom: 14 }}>
        <h3 style={{ marginTop: 0 }}>Your data</h3>
        <button className="btn" onClick={() => void download()}>Download my data (JSON)</button>
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0, color: 'var(--red-pencil, #c8372d)' }}>Delete my account &amp; data</h3>
        <p style={{ color: 'var(--ink-2)', fontSize: 13 }}>
          Deletes your account, sessions, tokens, and guides you own; anonymizes your audit entries.
          Type <code className="mono">DELETE</code> and confirm with your password.
        </p>
        <div className="field">
          <input className="input" style={{ width: 200, marginRight: 8 }} placeholder="Type DELETE" value={confirmDel} onChange={(e) => setConfirmDel(e.target.value)} />
          <input className="input" style={{ width: 200 }} type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button className="btn" disabled={confirmDel !== 'DELETE' || !password} onClick={() => void selfDelete()} style={{ color: 'var(--red-pencil, #c8372d)' }}>
          Delete my account
        </button>
        {msg && <div className="error-box" style={{ marginTop: 8 }}>{msg}</div>}
      </div>
    </div>
  );
}
