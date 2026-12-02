import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CaptureSession, Guide } from '../../../shared/types';
import { api, getToken } from '../api/client';
import { useAuth } from '../api/hooks';
import { VideoSection } from '../components/VideoSection';
import { VideoRecorder } from '../lib/recorder';

interface CapToken {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export function CapturePage() {
  const { workspace } = useAuth();
  const navigate = useNavigate();
  const isElectron = !!window.kraeon;

  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [tokens, setTokens] = useState<CapToken[]>([]);
  const [sessions, setSessions] = useState<CaptureSession[]>([]);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [err, setErr] = useState('');

  // desktop capture form
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [title, setTitle] = useState('');
  const [guideId, setGuideId] = useState('');
  const [status, setStatus] = useState<{ active: boolean; stepCount?: number; paused?: boolean }>({
    active: false,
  });
  const [recordVideo, setRecordVideo] = useState(false);
  const videoRec = useRef<VideoRecorder | null>(null);
  const videoHadSession = useRef(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    if (!workspace) return;
    try {
      const [t, s, g] = await Promise.all([
        api<{ tokens: CapToken[] }>('/api/capture/tokens'),
        api<{ sessions: CaptureSession[] }>(`/api/capture/sessions?workspace_id=${workspace.id}`),
        api<{ guides: Guide[] }>(`/api/guides?workspace_id=${workspace.id}`),
      ]);
      setTokens(t.tokens);
      setSessions(s.sessions);
      setGuides(g.guides);
      if (g.guides.length && !guideId) setGuideId(g.guides[0].id);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [workspace, guideId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!isElectron) return;
    poll.current = setInterval(async () => {
      const st = await window.kraeon!.capture.status();
      if (videoHadSession.current && !st.active && videoRec.current) {
        void videoRec.current.finish().then(() => { videoRec.current = null; void load(); });
        videoHadSession.current = false;
      }
      setStatus(st);
    }, 1000);
    return () => {
      if (poll.current) clearInterval(poll.current);
    };
  }, [isElectron]);

  const pair = async () => {
    const res = await api<{ code: string; expiresAt: string }>('/api/capture/pairing-code', {
      method: 'POST',
    });
    setCode(res);
  };

  const revoke = async (id: string) => {
    await api(`/api/capture/tokens/${id}`, { method: 'DELETE' });
    void load();
  };

  const startDesktop = async () => {
    setErr('');
    try {
      const body: Record<string, string> = { workspaceId: workspace!.id, source: 'desktop' };
      if (mode === 'new') {
        if (!title.trim()) {
          setErr('Give the guide a title.');
          return;
        }
        body.title = title.trim();
      } else {
        body.guideId = guideId;
      }
      const { session } = await api<{ session: CaptureSession }>('/api/capture/sessions', {
        method: 'POST',
        body,
      });
      const serverUrl = await window.kraeon!.serverUrl();
      const res = await window.kraeon!.capture.start({
        sessionId: session.id,
        token: getToken()!,
        serverUrl,
      });
      if (!res.ok) setErr(res.error ?? 'Could not start capture.');
      else if (recordVideo && window.kraeon) {
        try {
          const srcs = await window.kraeon.video.sources();
          const screen = srcs.find((x) => x.kind === 'screen') ?? srcs[0];
          if (screen) {
            const r = new VideoRecorder({ workspaceId: workspace!.id, sessionId: session.id, title: 'Capture session video' });
            await r.prepare(screen.id);
            await r.start();
            videoRec.current = r;
            videoHadSession.current = true;
          }
        } catch { /* video side-record is best-effort */ }
      }
      setStatus(await window.kraeon!.capture.status());
      void load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const control = async (action: 'pause' | 'resume' | 'restart' | 'discard' | 'finish') => {
    if (action === 'discard' && !confirm('Discard this capture? Recorded steps are deleted.')) return;
    await window.kraeon!.capture.control(action);
    setStatus(await window.kraeon!.capture.status());
    if (action === 'finish') {
      const s = await window.kraeon!.capture.status();
      // main focuses the editor itself; refresh list too
      void s;
      void load();
    }
  };

  return (
    <div className="page">
      <div className="page-head" style={{ maxWidth: 560, marginInline: 'auto' }}>
        <h1>Capture</h1>
      </div>
      {err && <div className="panel error-box" style={{ marginBottom: 16, maxWidth: 560, marginInline: 'auto' }}>{err}</div>}

      <div className="settings-grid" style={{ marginInline: 'auto' }}>
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Browser extension</h3>
          <p style={{ color: 'var(--ink-2)', marginTop: 0 }}>
            Load the unpacked extension in Chrome: <code>chrome://extensions</code> → Developer mode
            → Load unpacked → select the <code className="mono">kraeon-capture</code> extension folder
            (bundled with this app).
          </p>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
            {window.kraeon?.openExtensionDir && (
              <button className="btn" onClick={() => void window.kraeon!.openExtensionDir()}>
                Open extension folder
              </button>
            )}
            <a
              className="btn"
              href={`/api/extension.zip${getToken() ? `?token=${encodeURIComponent(getToken()!)}` : ''}`}
              download
            >
              Download extension (.zip)
            </a>
            <button className="btn" onClick={() => void pair()}>
              Pair extension
            </button>
            {code && (
              <span>
                Code: <strong className="mono" style={{ fontSize: 18 }}>{code.code}</strong>{' '}
                <span style={{ color: 'var(--ink-2)', fontSize: 13 }}>
                  (expires {new Date(code.expiresAt).toLocaleTimeString()})
                </span>
              </span>
            )}
          </div>
          {tokens.length > 0 && (
            <table className="list" style={{ marginTop: 12 }}>
              <thead>
                <tr>
                  <th>Paired extension</th>
                  <th>Created</th>
                  <th>Last used</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id} style={{ cursor: 'default' }}>
                    <td>{t.name}</td>
                    <td>{new Date(t.created_at).toLocaleString()}</td>
                    <td>{t.last_used_at ? new Date(t.last_used_at).toLocaleString() : '—'}</td>
                    <td>
                      <button className="btn small danger" onClick={() => void revoke(t.id)}>
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {isElectron && (
          <div className="panel">
            <h3 style={{ marginBottom: 8 }}>Desktop capture</h3>
            {!status.active ? (
              <>
                <div className="field">
                  <label>
                    <input type="radio" checked={mode === 'new'} onChange={() => setMode('new')} />{' '}
                    New guide
                  </label>
                  <input
                    className="input"
                    placeholder="Guide title"
                    disabled={mode !== 'new'}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>
                    <input
                      type="radio"
                      checked={mode === 'existing'}
                      onChange={() => setMode('existing')}
                    />{' '}
                    Add to existing guide
                  </label>
                  <select
                    className="input"
                    disabled={mode !== 'existing'}
                    value={guideId}
                    onChange={(e) => setGuideId(e.target.value)}
                  >
                    {guides.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                  </select>
                </div>
                <label style={{ display: 'block', fontSize: 13, marginBottom: 10 }}>
                  <input type="checkbox" checked={recordVideo} onChange={(e) => setRecordVideo(e.target.checked)} />{' '}
                  Also record screen video
                </label>
                <button className="btn primary" onClick={() => void startDesktop()}>
                  Start desktop capture
                </button>
                <p style={{ color: 'var(--ink-2)', fontSize: 13 }}>
                  Records clicks and screenshots across all apps. Ctrl+Alt+P pauses.
                </p>
              </>
            ) : (
              <>
                <p>
                  <span className="badge" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
                    {status.paused ? 'Paused' : 'Recording'}
                  </span>{' '}
                  {status.stepCount} step{status.stepCount === 1 ? '' : 's'}
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn" onClick={() => void control(status.paused ? 'resume' : 'pause')}>
                    {status.paused ? 'Resume' : 'Pause'}
                  </button>
                  <button className="btn" onClick={() => void control('restart')}>
                    Restart
                  </button>
                  <button className="btn danger" onClick={() => void control('discard')}>
                    Discard
                  </button>
                  <button className="btn primary" onClick={() => void control('finish')}>
                    Finish
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        <VideoSection workspaceId={workspace?.id ?? ''} />

        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Recent capture sessions</h3>
          {sessions.length === 0 && (
            <p style={{ color: 'var(--ink-2)' }}>No capture sessions yet.</p>
          )}
          {sessions.length > 0 && (
            <table className="list">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>State</th>
                  <th>Guide</th>
                  <th>Started</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() => s.state !== 'discarded' && navigate(`/guides/${s.guide_id}/edit`)}
                  >
                    <td>{s.source}</td>
                    <td>
                      <span className={`badge ${s.state === 'finished' ? 'published' : 'draft'}`}>
                        {s.state}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>{s.guide_id.slice(0, 8)}</td>
                    <td>{new Date(s.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
