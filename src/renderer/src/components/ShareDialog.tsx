import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../api/hooks';
import type { Guide, WorkspaceMember } from '../../../shared/types';

interface AccessRow {
  user_id: string;
  role: 'view' | 'edit';
  name: string;
  email: string;
}

export function ShareDialog({
  guide,
  workspaceId,
  onClose,
  onGuide,
}: {
  guide: Guide;
  workspaceId: string;
  onClose: () => void;
  onGuide: (g: Guide) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [access, setAccess] = useState<AccessRow[]>([]);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [pins, setPins] = useState<{ id: string; page_url: string }[]>([]);
  const [pinUrl, setPinUrl] = useState('');
  const solo = useAuth().edition === 'solo';

  const loadPins = () =>
    api<{ pins: { id: string; page_url: string; guide_id: string }[] }>('/api/pins')
      .then((r) => setPins(r.pins.filter((p) => p.guide_id === guide.id)))
      .catch(() => undefined);
  const addPin = async () => {
    await api('/api/pins', { method: 'POST', body: { guide_id: guide.id, page_url: pinUrl.trim() } });
    setPinUrl('');
    void loadPins();
  };
  const removePin = async (id: string) => {
    await api(`/api/pins/${id}`, { method: 'DELETE' });
    void loadPins();
  };

  useEffect(() => {
    void loadPins();
    void (async () => {
      if (window.kraeon?.teamInfo) {
        const t = await window.kraeon.teamInfo().catch(() => null);
        if (t?.enabled) setLanUrls(t.lanUrls);
      }
      const a = await api<{ overrides: AccessRow[]; members: WorkspaceMember[] }>(
        `/api/guides/${guide.id}/access`,
      ).catch(() => null);
      if (a) {
        setAccess(a.overrides);
        setMembers(a.members);
      }
    })();
  }, [guide.id]);

  const setVis = async (visibility: string) => {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ guide: Guide }>(`/api/guides/${guide.id}/visibility`, {
        method: 'PATCH',
        body: { visibility },
      });
      onGuide(r.guide);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const regen = async () => {
    const r = await api<{ share_token: string | null }>(`/api/guides/${guide.id}/share-token`, {
      method: 'POST',
    });
    onGuide({ ...guide, share_token: r.share_token });
    setCopied('New link generated — old links no longer work.');
  };

  const shareUrl = guide.share_token
    ? `${lanUrls[0] ?? window.location.origin}/s/${guide.share_token}`
    : '';
  const embedCode = guide.share_token
    ? `<iframe src="${shareUrl.replace('/s/', '/embed/')}" width="760" height="600" style="border:0" loading="lazy" title="${guide.title}"></iframe>\n<script>window.addEventListener('message',function(e){var f=document.querySelector('iframe[src*="/embed/${guide.share_token}"]');if(f&&e.data&&e.data.kraeonHeight)f.style.height=e.data.kraeonHeight+'px'})</script>`
    : '';

  const copy = async (text: string, label: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopied(label);
  };

  const publish = async () => {
    if (!window.kraeon?.publishFolder) return setErr('Publish to folder is available in the desktop app.');
    const r = await window.kraeon.publishFolder(workspaceId);
    setCopied(r.ok ? `Published ${r.pages} guide(s) + ${r.images} image(s) to ${r.dir}` : 'Cancelled');
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="Share guide" style={{ maxWidth: 560, textAlign: 'left' }}>
        <h2 style={{ marginTop: 0 }}>Share “{guide.title}”</h2>
        <label className="field">
          <span>Visibility</span>
          <select
            className="input"
            value={guide.visibility}
            disabled={busy}
            onChange={(e) => void setVis(e.target.value)}
          >
            <option value="private">Private — only you</option>
            <option value="workspace">Workspace — any signed-in member</option>
            <option value="public">Public link — anyone with the link</option>
          </select>
        </label>
        {err && <div className="error-box">{err}</div>}
        {guide.visibility === 'public' && guide.share_token && (
          <>
            <label className="field">
              <span>Share link{lanUrls.length ? ' (LAN)' : ''}</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <input className="input mono" readOnly value={shareUrl} />
                <button className="btn" onClick={() => void copy(shareUrl, 'Link copied')}>
                  Copy
                </button>
              </div>
            </label>
            <p className="muted" style={{ fontSize: 12 }}>
              {lanUrls.length
                ? 'Team mode is on — this link works for anyone on your network.'
                : 'This link is served by your local Kraeon server — it only works on this machine unless you enable Team mode or expose the port.'}
            </p>
            <label className="field">
              <span>Embed code</span>
              <textarea className="input mono" readOnly rows={4} value={embedCode} />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn small" onClick={() => void copy(embedCode, 'Embed code copied')}>
                Copy embed code
              </button>
              <button className="btn small" onClick={() => void regen()}>
                Regenerate link (revokes old)
              </button>
            </div>
          </>
        )}
        {window.kraeon?.publishFolder && (
          <div style={{ marginTop: 12 }}>
            <button className="btn small" onClick={() => void publish()}>
              Publish workspace to folder…
            </button>
            <p className="muted" style={{ fontSize: 12 }}>
              Writes a static site (index + one page per guide + images) you can host anywhere or drop
              into a knowledge base. Re-running overwrites in place.
            </p>
          </div>
        )}
        <hr />
        <h3 style={{ margin: '8px 0' }}>Pin to website</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          The browser extension shows this guide on pages matching the URL pattern (
          <code className="mono">*</code> = wildcard).
        </p>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <input
            className="input mono"
            style={{ flex: 1 }}
            placeholder="https://app.example.com/billing/*"
            value={pinUrl}
            onChange={(e) => setPinUrl(e.target.value)}
          />
          <button className="btn small" disabled={!pinUrl.trim()} onClick={() => void addPin()}>
            Pin
          </button>
        </div>
        {pins.map((p) => (
          <div key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
            <code className="mono" style={{ flex: 1, fontSize: 12 }}>{p.page_url}</code>
            <button className="btn small" onClick={() => void removePin(p.id)}>
              Remove
            </button>
          </div>
        ))}
        {!solo && (
          <>
            <hr />
            <h3 style={{ margin: '8px 0' }}>Restrict access (optional)</h3>
            <p className="muted" style={{ fontSize: 12 }}>
              Overrides apply on top of workspace roles — set a member to “view” or “edit”, or leave
              unset to use their workspace role.
            </p>
            {members.map((m) => {
              const ov = access.find((a) => a.user_id === m.user_id);
              return (
                <div key={m.user_id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ flex: 1 }}>{m.name ?? m.user_id}</span>
                  <select
                    className="input"
                    style={{ width: 120 }}
                    value={ov?.role ?? ''}
                    onChange={async (e) => {
                      const v = e.target.value;
                      if (!v) await api(`/api/guides/${guide.id}/access/${m.user_id}`, { method: 'DELETE' });
                      else
                        await api(`/api/guides/${guide.id}/access/${m.user_id}`, {
                          method: 'PUT',
                          body: { role: v },
                        });
                      const a = await api<{ overrides: AccessRow[] }>(`/api/guides/${guide.id}/access`);
                      setAccess(a.overrides);
                    }}
                  >
                    <option value="">Workspace role</option>
                    <option value="view">View only</option>
                    <option value="edit">Can edit</option>
                  </select>
                </div>
              );
            })}
          </>
        )}
        {copied && <div className="muted" style={{ marginTop: 8 }}>{copied}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
