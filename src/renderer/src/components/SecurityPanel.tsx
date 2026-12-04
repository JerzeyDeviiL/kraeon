import { useState } from 'react';
import { api } from '../api/client';

interface Props {
  settings: Record<string, string>;
  set: (key: string, value: string) => Promise<void>;
  orgRole?: string;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="kv">
      <span className="k">{label}</span>
      <span>{children}</span>
    </div>
  );
}

export function SecurityPanel({ settings, set, orgRole }: Props) {
  const isOrgAdmin = orgRole === 'owner' || orgRole === 'admin';
  const [scimToken, setScimToken] = useState('');
  const on = (k: string) => settings[k] === '1';
  const val = (k: string, d = '') => settings[k] ?? d;

  const genScim = async () => {
    const r = await api<{ token: string }>('/api/security/scim-token', { method: 'POST' });
    setScimToken(r.token);
  };

  return (
    <>
      <div className="panel">
        <h3 style={{ marginBottom: 8 }}>Single sign-on — Google</h3>
        <fieldset disabled={!isOrgAdmin} style={{ border: 0, padding: 0, margin: 0 }}>
        <Row label="Enable Google sign-in">
          <input type="checkbox" checked={on('sso.google.enabled')} onChange={(e) => void set('sso.google.enabled', e.target.checked ? '1' : '0')} />
        </Row>
        <Row label="OAuth client ID">
          <input className="input" style={{ width: 280 }} value={val('sso.google.clientId')} onChange={(e) => void set('sso.google.clientId', e.target.value)} placeholder="….apps.googleusercontent.com" />
        </Row>
        <Row label="OAuth client secret">
          <input className="input" style={{ width: 280 }} type="password" value={val('sso.google.clientSecret')} onChange={(e) => void set('sso.google.clientSecret', e.target.value)} placeholder={settings['sso.google.clientSecretSet'] === '1' ? 'Saved — enter a new value to replace' : ''} />
        </Row>
        <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 8 }}>
          In Google Cloud Console create an OAuth client (Web application) with redirect URI{' '}
          <code>http://127.0.0.1:47821/api/auth/google/callback</code> for this desktop, or your
          HTTPS Team-mode URL for browser sign-in — Google requires HTTPS for non-localhost
          redirects.
        </p>
        </fieldset>
      </div>

      <div className="panel">
        <h3 style={{ marginBottom: 8 }}>Single sign-on — SAML 2.0</h3>
        <fieldset disabled={!isOrgAdmin} style={{ border: 0, padding: 0, margin: 0 }}>
        <Row label="Enable SAML sign-in">
          <input type="checkbox" checked={on('sso.saml.enabled')} onChange={(e) => void set('sso.saml.enabled', e.target.checked ? '1' : '0')} />
        </Row>
        <Row label="IdP SSO URL (entry point)">
          <input className="input" style={{ width: 280 }} value={val('sso.saml.entryPoint')} onChange={(e) => void set('sso.saml.entryPoint', e.target.value)} placeholder="https://idp.example.com/sso" />
        </Row>
        <Row label="IdP certificate (PEM)">
          <textarea className="input mono" rows={4} style={{ width: 280 }} value={val('sso.saml.cert')} onChange={(e) => void set('sso.saml.cert', e.target.value)} placeholder="-----BEGIN CERTIFICATE-----…" />
        </Row>
        <Row label="SP entity ID">
          <input className="input" style={{ width: 160 }} value={val('sso.saml.issuer', 'kraeon')} onChange={(e) => void set('sso.saml.issuer', e.target.value)} />
        </Row>
        <Row label="Group → workspace map">
          <input
            className="input mono" style={{ width: 280 }}
            value={val('sso.groupMap')}
            onChange={(e) => void set('sso.groupMap', e.target.value)}
            placeholder='{"IdP group": "<workspaceId>:<role>"}'
            title='JSON: {"IdP group name": "workspace-id:admin|editor|viewer"}'
          />
        </Row>
        <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 8 }}>
          SP metadata: <code>/api/auth/saml/metadata</code> · ACS: <code>/api/auth/saml/callback</code> ·
          Attributes read: email/mail/NameID, displayName/name, groups/Group.
        </p>
        </fieldset>
      </div>

      <div className="panel">
        <h3 style={{ marginBottom: 8 }}>SSO provisioning &amp; enforcement</h3>
        <fieldset disabled={!isOrgAdmin} style={{ border: 0, padding: 0, margin: 0 }}>
        <Row label="Allowed email domains">
          <input className="input" style={{ width: 220 }} value={val('sso.allowedDomains')} onChange={(e) => void set('sso.allowedDomains', e.target.value)} placeholder="example.com, corp.io (blank = any)" />
        </Row>
        <Row label="Auto-provision new SSO users">
          <input type="checkbox" checked={settings['sso.jit'] !== '0'} onChange={(e) => void set('sso.jit', e.target.checked ? '1' : '0')} />
        </Row>
        <Row label="Default workspace role">
          <select value={val('sso.jitRole', 'editor')} onChange={(e) => void set('sso.jitRole', e.target.value)}>
            <option value="viewer">viewer</option>
            <option value="editor">editor</option>
            <option value="admin">admin</option>
          </select>
        </Row>
        <Row label="Require SSO for everyone">
          <input type="checkbox" checked={on('sso.require')} onChange={(e) => void set('sso.require', e.target.checked ? '1' : '0')} />
        </Row>
        <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 8 }}>
          When enforced, password sign-in is disabled for all users except the organization owner
          (break-glass). Configure and test an SSO provider before turning this on.
        </p>
        </fieldset>
        {!isOrgAdmin && <p className="muted" style={{ fontSize: 12 }}>Only organization admins can change these settings.</p>}
      </div>

      <div className="panel">
        <h3 style={{ marginBottom: 8 }}>SCIM 2.0 provisioning</h3>
        <p style={{ color: 'var(--ink-2)', fontSize: 13, marginTop: 0 }}>
          Base URL <code>/scim/v2</code> — configure your IdP (Okta, Entra) with a bearer token.
          {!isOrgAdmin && ' Only organization admins can generate tokens.'}
        </p>
        {isOrgAdmin && <button className="btn" onClick={() => void genScim()}>Generate SCIM token</button>}
        {scimToken && (
          <p style={{ marginTop: 8 }}>
            <code className="mono" style={{ userSelect: 'all' }}>{scimToken}</code>
            <br />
            <span style={{ color: 'var(--ink-2)', fontSize: 12 }}>Shown once — store it in your IdP now.</span>
          </p>
        )}
      </div>
    </>
  );
}
