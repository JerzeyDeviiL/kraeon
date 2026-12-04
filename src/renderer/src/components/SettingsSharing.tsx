// Phase-5 settings panels: Team mode, API tokens, Webhooks, Integrations,
// workspace members + invites.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="panel">
      <h3 style={{ marginBottom: 8 }}>{title}</h3>
      {children}
    </div>
  );
}

export function TeamModePanel({
  settings,
  set,
  readOnly,
}: {
  settings: Record<string, string>;
  set: (k: string, v: string) => Promise<void>;
  readOnly?: boolean;
}) {
  const [info, setInfo] = useState<{ enabled: boolean; lanUrls: string[] } | null>(null);
  useEffect(() => {
    if (window.kraeon?.teamInfo) void window.kraeon.teamInfo().then(setInfo);
  }, []);
  const on = settings['team.enabled'] === '1';
  return (
    <Panel title="Team mode (LAN sharing)">
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" checked={on} onChange={(e) => void set('team.enabled', e.target.checked ? '1' : '0')} />
        Share this Kraeon server on your local network
      </label>
      </fieldset>
      {readOnly && <p className="muted" style={{ fontSize: 12 }}>Only organization admins can change this.</p>}
      <p className="muted" style={{ fontSize: 13 }}>
        Binds the server to all interfaces so teammates on your network can open the app, share links
        and embeds in their browser. <strong>Traffic is plain HTTP</strong> — only enable on trusted
        networks. Restart the app after changing this.
      </p>
      {info?.enabled && info.lanUrls.length > 0 && (
        <div className="kv">
          <span className="k">LAN URLs</span>
          <span className="mono">{info.lanUrls.join(', ')}</span>
        </div>
      )}
    </Panel>
  );
}

export function ApiTokensPanel() {
  const [tokens, setTokens] = useState<{ id: string; name: string; created_at: string; last_used_at: string | null }[]>([]);
  const [name, setName] = useState('');
  const [scope, setScope] = useState('read');
  const [shown, setShown] = useState('');
  const [docsOpen, setDocsOpen] = useState(false);
  const load = () => void api<{ tokens: typeof tokens }>('/api/tokens').then((r) => setTokens(r.tokens));
  useEffect(load, []);
  return (
    <Panel title="API access">
      <p className="muted" style={{ fontSize: 13 }}>
        Tokens authenticate the REST API at <span className="mono">/api/v1</span> (120 req/min each).
      </p>
      {tokens.map((t) => (
        <div key={t.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>
          <span style={{ flex: 1 }}>{t.name}</span>
          <span className="muted" style={{ fontSize: 12 }}>
            {t.last_used_at ? `last used ${t.last_used_at.slice(0, 10)}` : 'never used'}
          </span>
          <button className="btn small" onClick={async () => { await api(`/api/tokens/${t.id}`, { method: 'DELETE' }); load(); }}>
            Revoke
          </button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <input className="input" placeholder="Token name" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="input" value={scope} onChange={(e) => setScope(e.target.value)} style={{ width: 100 }}>
          <option value="read">Read</option>
          <option value="write">Write</option>
        </select>
        <button
          className="btn"
          onClick={async () => {
            const r = await api<{ token: string }>('/api/tokens', { method: 'POST', body: { name, scopes: scope } });
            setShown(r.token);
            setName('');
            load();
          }}
        >
          Create
        </button>
      </div>
      {shown && (
        <p className="mono" style={{ fontSize: 12, wordBreak: 'break-all', background: 'var(--sunk)', padding: 8, borderRadius: 6 }}>
          {shown} — copy now; it won't be shown again.
        </p>
      )}
      <button className="btn small" style={{ marginTop: 8 }} onClick={() => setDocsOpen((v) => !v)}>
        {docsOpen ? 'Hide' : 'Show'} API reference
      </button>
      {docsOpen && <ApiDocs />}
    </Panel>
  );
}

function ApiDocs() {
  return (
    <div className="mono" style={{ fontSize: 12, marginTop: 8, lineHeight: 1.7 }}>
      <div>Auth: <code>Authorization: Bearer krn_…</code></div>
      <div>GET <code>/api/v1/openapi.json</code> — full OpenAPI spec</div>
      <div>GET <code>/api/v1/workspaces</code></div>
      <div>GET/POST <code>/api/v1/guides</code> · GET/PATCH/DELETE <code>/api/v1/guides/:id</code></div>
      <div>GET <code>/api/v1/guides/:id?format=markdown|html|json</code></div>
      <div>GET/POST <code>/api/v1/guides/:id/steps</code> · PATCH/DELETE <code>/api/v1/steps/:id</code></div>
    </div>
  );
}

export function WebhooksPanel({ workspaceId }: { workspaceId: string }) {
  const [hooks, setHooks] = useState<{ id: string; url: string; events: string[] }[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [form, setForm] = useState({ url: '', secret: '', events: ['guide.updated'] as string[] });
  const [deliveries, setDeliveries] = useState<Record<string, { id: string; event: string; status: string; response_code: number | null; attempts: number; created_at: string; error: string | null }[]>>({});
  const [msg, setMsg] = useState('');
  const load = () =>
    void api<{ hooks: typeof hooks; available_events: string[] }>(`/api/workspaces/${workspaceId}/webhooks`).then((r) => {
      setHooks(r.hooks);
      setEvents(r.available_events);
    });
  useEffect(() => { load(); }, [workspaceId]);
  const loadDeliveries = (id: string) =>
    void api<{ deliveries: never[] }>(`/api/webhooks/${id}/deliveries`).then((r) => setDeliveries((d) => ({ ...d, [id]: r.deliveries })));
  return (
    <Panel title="Webhooks">
      {hooks.map((h) => (
        <div key={h.id} style={{ borderBottom: '1px solid var(--ink-3,#eee)', padding: '6px 0' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="mono" style={{ flex: 1, fontSize: 12 }}>{h.url}</span>
            <span className="muted" style={{ fontSize: 12 }}>{h.events.join(', ')}</span>
            <button className="btn small" onClick={async () => {
              const r = await api<{ ok: boolean; status?: number; error?: string }>(`/api/webhooks/${h.id}/test`, { method: 'POST' });
              setMsg(r.ok ? `Test delivered (HTTP ${r.status})` : `Test failed: ${r.error ?? r.status}`);
            }}>Test</button>
            <button className="btn small" onClick={() => void loadDeliveries(h.id)}>Log</button>
            <button className="btn small" onClick={async () => { await api(`/api/webhooks/${h.id}`, { method: 'DELETE' }); load(); }}>Delete</button>
          </div>
          {deliveries[h.id]?.map((d) => (
            <div key={d.id} className="muted" style={{ fontSize: 12, paddingLeft: 8 }}>
              {d.created_at.slice(0, 16).replace('T', ' ')} · {d.event} · {d.status}
              {d.response_code ? ` · HTTP ${d.response_code}` : ''}
              {d.attempts > 1 ? ` · ${d.attempts} attempts` : ''}
              {d.error ? ` · ${d.error}` : ''}
            </div>
          ))}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <input className="input" style={{ flex: 2, minWidth: 200 }} placeholder="https://example.com/hook" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
        <input className="input" style={{ flex: 1, minWidth: 120 }} placeholder="Secret (optional)" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} />
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
        {events.map((ev) => (
          <label key={ev} style={{ fontSize: 13, display: 'flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={form.events.includes(ev)}
              onChange={(e) =>
                setForm({ ...form, events: e.target.checked ? [...form.events, ev] : form.events.filter((x) => x !== ev) })
              }
            />
            {ev}
          </label>
        ))}
        <button
          className="btn small"
          onClick={async () => {
            await api(`/api/workspaces/${workspaceId}/webhooks`, { method: 'POST', body: form });
            setForm({ url: '', secret: '', events: ['guide.updated'] });
            load();
          }}
        >
          Add webhook
        </button>
      </div>
      {msg && <p className="muted" style={{ fontSize: 12 }}>{msg}</p>}
    </Panel>
  );
}

export function MembersPanel({ workspaceId }: { workspaceId: string }) {
  const [members, setMembers] = useState<{ user_id: string; role: string; name?: string; email?: string }[]>([]);
  const [invites, setInvites] = useState<{ id: string; email: string; role: string; token: string; expires_at: string | null }[]>([]);
  const [role, setRole] = useState('editor');
  const [link, setLink] = useState('');
  const [err, setErr] = useState('');
  const load = () => {
    void api<{ members: typeof members }>(`/api/workspaces/${workspaceId}/members`).then((r) => setMembers(r.members)).catch((e) => setErr(e.message));
    void api<{ invites: typeof invites }>(`/api/workspaces/${workspaceId}/invites`).then((r) => setInvites(r.invites)).catch(() => {});
  };
  useEffect(() => { load(); }, [workspaceId]);
  return (
    <Panel title="Members & invites">
      {err && <div className="error-box">{err}</div>}
      {members.map((m) => (
        <div key={m.user_id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>
          <span style={{ flex: 1 }}>{m.name ?? m.email ?? m.user_id}</span>
          <select
            className="input"
            style={{ width: 110 }}
            value={m.role}
            onChange={async (e) => {
              await api(`/api/workspaces/${workspaceId}/members/${m.user_id}`, { method: 'PATCH', body: { role: e.target.value } });
              load();
            }}
          >
            <option value="admin">Admin</option>
            <option value="editor">Editor</option>
            <option value="viewer">Viewer</option>
          </select>
          <button className="btn small" onClick={async () => { await api(`/api/workspaces/${workspaceId}/members/${m.user_id}`, { method: 'DELETE' }); load(); }}>
            Remove
          </button>
        </div>
      ))}
      <h4 style={{ margin: '12px 0 4px' }}>Invite</h4>
      <div style={{ display: 'flex', gap: 8 }}>
        <select className="input" style={{ width: 110 }} value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="editor">Editor</option>
          <option value="viewer">Viewer</option>
          <option value="admin">Admin</option>
        </select>
        <button
          className="btn"
          onClick={async () => {
            const r = await api<{ url: string }>(`/api/workspaces/${workspaceId}/invites`, { method: 'POST', body: { role } });
            const abs = `${window.location.origin}/#${r.url}`;
            setLink(abs);
            await navigator.clipboard.writeText(abs).catch(() => {});
            load();
          }}
        >
          Create invite link
        </button>
      </div>
      {link && <p className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>{link} (copied — expires in 7 days, single use)</p>}
      {invites.map((i) => (
        <div key={i.id} className="muted" style={{ fontSize: 12, display: 'flex', gap: 8 }}>
          <span style={{ flex: 1 }}>Pending invite ({i.role}){i.expires_at ? ` · expires ${i.expires_at.slice(0, 10)}` : ''}</span>
          <button className="btn small" onClick={async () => { await api(`/api/invites/${i.id}`, { method: 'DELETE' }); load(); }}>Revoke</button>
        </div>
      ))}
      <p className="muted" style={{ fontSize: 12 }}>
        <Link to="/org">Organization admin</Link> — manage all users, workspaces and org settings.
      </p>
    </Panel>
  );
}

export function IntegrationsPanel() {
  const [notion, setNotion] = useState({ token: '', parent_page_id: '' });
  const [conf, setConf] = useState({ site_url: '', email: '', token: '', space_key: '' });
  const [masked, setMasked] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!window.kraeon?.integrationLoad) return;
    // tokens come back masked; non-secret fields prefill, token stays blank
    void window.kraeon.integrationLoad('notion').then((c) => {
      if (!c) return;
      const { token_masked, connected, ...fields } = c as Record<string, unknown>;
      if (connected) setMasked((m) => ({ ...m, notion: String(token_masked ?? '') }));
      setNotion({ token: '', ...fields } as never);
    });
    void window.kraeon.integrationLoad('confluence').then((c) => {
      if (!c) return;
      const { token_masked, connected, ...fields } = c as Record<string, unknown>;
      if (connected) setMasked((m) => ({ ...m, confluence: String(token_masked ?? '') }));
      setConf({ token: '', ...fields } as never);
    });
  }, []);
  const save = async (provider: string, blob: Record<string, string>) => {
    const r = await window.kraeon!.integrationSave(provider, blob);
    setMsg(r.ok ? `${provider} credentials saved (encrypted).` : r.error ?? 'Failed');
  };
  if (!window.kraeon?.integrationSave)
    return (
      <Panel title="Integrations">
        <p className="muted" style={{ fontSize: 13 }}>
          Notion/Confluence push is available in the desktop app (credentials are stored encrypted).
        </p>
      </Panel>
    );
  return (
    <Panel title="Integrations">
      <h4 style={{ margin: '4px 0' }}>Notion</h4>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder={masked.notion ? `Token saved (${masked.notion}) — leave blank to keep` : 'Internal integration token'} value={notion.token} onChange={(e) => setNotion({ ...notion, token: e.target.value })} />
        <input className="input" style={{ flex: 1, minWidth: 160 }} placeholder="Parent page ID" value={notion.parent_page_id} onChange={(e) => setNotion({ ...notion, parent_page_id: e.target.value })} />
        <button className="btn small" onClick={() => void save('notion', notion)}>Save</button>
      </div>
      <h4 style={{ margin: '10px 0 4px' }}>Confluence Cloud</h4>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input className="input" style={{ flex: 1, minWidth: 160 }} placeholder="Site URL (https://x.atlassian.net)" value={conf.site_url} onChange={(e) => setConf({ ...conf, site_url: e.target.value })} />
        <input className="input" style={{ flex: 1, minWidth: 140 }} placeholder="Email" value={conf.email} onChange={(e) => setConf({ ...conf, email: e.target.value })} />
        <input className="input" style={{ flex: 1, minWidth: 140 }} placeholder={masked.confluence ? `API token saved (${masked.confluence}) — leave blank to keep` : 'API token'} value={conf.token} onChange={(e) => setConf({ ...conf, token: e.target.value })} />
        <input className="input" style={{ width: 90 }} placeholder="Space" value={conf.space_key} onChange={(e) => setConf({ ...conf, space_key: e.target.value })} />
        <button className="btn small" onClick={() => void save('confluence', conf)}>Save</button>
      </div>
      {msg && <p className="muted" style={{ fontSize: 12 }}>{msg}</p>}
      <p className="muted" style={{ fontSize: 12 }}>
        Once connected, “Push to Notion / Confluence” appears in a guide's Export menu.
      </p>
    </Panel>
  );
}
