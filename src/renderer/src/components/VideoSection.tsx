import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Video } from '../../../shared/types';
import { api, apiUrl, getToken } from '../api/client';
import { VideoRecorder, listAudioInputs } from '../lib/recorder';

interface Source {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumb: string;
  icon: string | null;
}

function fmtDur(ms: number | null): string {
  if (!ms) return '—';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function VideoSection({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const [videos, setVideos] = useState<Video[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [picking, setPicking] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [micOn, setMicOn] = useState(false);
  const [micId, setMicId] = useState('');
  const [mics, setMics] = useState<{ id: string; label: string }[]>([]);
  const [sysAudio, setSysAudio] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [recorder, setRecorder] = useState<VideoRecorder | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [paused, setPaused] = useState(false);
  const [err, setErr] = useState('');
  const previewRef = useRef<HTMLVideoElement>(null);
  const meterRef = useRef<HTMLCanvasElement>(null);
  const meterStream = useRef<MediaStream | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const isElectron = !!window.kraeon;

  const load = useCallback(async () => {
    const { videos } = await api<{ videos: Video[] }>(`/api/workspaces/${workspaceId}/videos`);
    setVideos(videos);
  }, [workspaceId]);

  useEffect(() => { void load(); }, [load]);

  // mic level meter
  useEffect(() => {
    if (!micOn || !micId) {
      meterStream.current?.getTracks().forEach((t) => t.stop());
      meterStream.current = null;
      return;
    }
    let raf = 0;
    let ctx: AudioContext | null = null;
    void navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: micId } } })
      .then((s) => {
        meterStream.current = s;
        ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(s);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const buf = new Uint8Array(analyser.frequencyBinCount);
        const draw = () => {
          analyser.getByteTimeDomainData(buf);
          let max = 0;
          for (const v of buf) max = Math.max(max, Math.abs(v - 128));
          const c = meterRef.current;
          if (c) {
            const g = c.getContext('2d')!;
            g.clearRect(0, 0, c.width, c.height);
            g.fillStyle = 'var(--rail)';
            g.fillRect(0, 0, c.width, c.height);
            g.fillStyle = max > 20 ? 'var(--green)' : 'var(--amber)';
            g.fillRect(0, 0, Math.min(c.width, (max / 60) * c.width), c.height);
          }
          raf = requestAnimationFrame(draw);
        };
        draw();
      })
      .catch(() => undefined);
    return () => {
      cancelAnimationFrame(raf);
      void ctx?.close();
      meterStream.current?.getTracks().forEach((t) => t.stop());
      meterStream.current = null;
    };
  }, [micOn, micId]);

  const openPicker = async () => {
    setErr('');
    setPicking(true);
    const [srcs, ms] = await Promise.all([
      window.kraeon!.video.sources(),
      listAudioInputs(),
    ]);
    setSources(srcs);
    setMics(ms);
    if (ms.length && !micId) setMicId(ms[0].id);
  };

  const startRecording = async (src: Source) => {
    setSource(src);
    setPicking(false);
    const r = new VideoRecorder({
      workspaceId,
      micDeviceId: micOn ? micId : null,
      systemAudio: sysAudio,
      onTick: (secs, p) => {
        setElapsed(secs);
        setPaused(p);
        const t = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
        void window.kraeon?.video.hudUpdate({ time: t, paused: p });
      },
    });
    try {
      await r.prepare(src.id);
      setRecorder(r);
      if (previewRef.current) r.attachPreview(previewRef.current);
      if (window.kraeon?.video?.countdown) {
        // Native flow: main minimizes the window and shows per-display
        // countdown overlays; Esc cancels and we drop the prepared stream.
        const res = await window.kraeon.video.countdown(3);
        if (!res.ok) {
          await r.discard();
          setRecorder(null);
          return;
        }
      } else {
        for (let i = 3; i > 0; i--) {
          setCountdown(i);
          await new Promise((res) => setTimeout(res, 1000));
        }
        setCountdown(0);
      }
      await r.start();
      void window.kraeon?.video.hudOpen();
    } catch (e) {
      setErr((e as Error).message);
      setRecorder(null);
    }
  };

  useEffect(() => {
    const off = window.kraeon?.video.onControl((action) => {
      setRecorder((r) => {
        if (!r) return r;
        if (action === 'pause') { if (r.paused) r.resume(); else r.pause(); }
        if (action === 'finish') void r.finish().then(() => { void window.kraeon?.video.hudClose(); void load(); setRecorder(null); });
        if (action === 'discard') void r.discard().then(() => { void window.kraeon?.video.hudClose(); setRecorder(null); });
        if (action === 'restart') void r.discard().then(() => source && startRecording(source));
        return r;
      });
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const stopAll = async (save: boolean) => {
    if (!recorder) return;
    void window.kraeon?.video.hudClose();
    if (save) await recorder.finish();
    else await recorder.discard();
    setRecorder(null);
    void load();
  };

  const importFile = async (f: File) => {
    const fd = new FormData();
    fd.set('workspaceId', workspaceId);
    fd.set('title', f.name.replace(/\.[^.]+$/, ''));
    fd.set('file', f);
    const res = await fetch(await apiUrl('/api/videos/import'), {
      method: 'POST',
      headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
      credentials: 'include',
      body: fd,
    });
    if (!res.ok) { setErr('Import failed.'); return; }
    void load();
  };

  const del = async (v: Video) => {
    if (!confirm(`Delete "${v.title}"? This cannot be undone.`)) return;
    await api(`/api/videos/${v.id}`, { method: 'DELETE' });
    void load();
  };

  const token = getToken();

  return (
    <>
      {isElectron && (
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Record video</h3>
          {err && <div className="error-box" style={{ padding: 8, marginBottom: 8 }}>{err}</div>}
          {!recorder && countdown === 0 && !picking && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn primary" onClick={() => void openPicker()}>
                Record video
              </button>
              <button className="btn" onClick={() => importRef.current?.click()}>
                Import video file…
              </button>
              <input
                ref={importRef}
                type="file"
                accept=".webm,.mp4,.mov,video/webm,video/mp4,video/quicktime"
                style={{ display: 'none' }}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }}
              />
            </div>
          )}
          {picking && (
            <div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(160px,1fr))', gap: 10, marginBottom: 12 }}>
                {sources.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => void startRecording(s)}
                    style={{ border: '1px solid var(--rail)', background: 'var(--sheet)', padding: 6, cursor: 'pointer', textAlign: 'left' }}
                  >
                    <img src={s.thumb} alt="" style={{ width: '100%', display: 'block', marginBottom: 4 }} />
                    <div style={{ fontSize: 12, display: 'flex', gap: 4, alignItems: 'center' }}>
                      {s.icon && <img src={s.icon} width={14} height={14} alt="" />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--ink-2)' }}>{s.kind}</div>
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ fontSize: 13 }}>
                  <input type="checkbox" checked={micOn} onChange={(e) => setMicOn(e.target.checked)} /> Microphone
                </label>
                {micOn && (
                  <>
                    <select className="input" style={{ maxWidth: 220 }} value={micId} onChange={(e) => setMicId(e.target.value)}>
                      {mics.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </select>
                    <canvas ref={meterRef} width={120} height={10} style={{ border: '1px solid var(--rail)' }} />
                  </>
                )}
                <label style={{ fontSize: 13 }}>
                  <input type="checkbox" checked={sysAudio} onChange={(e) => setSysAudio(e.target.checked)} /> System audio
                </label>
                <button className="btn small" onClick={() => setPicking(false)}>Cancel</button>
              </div>
            </div>
          )}
          {countdown > 0 && (
            <div style={{ fontSize: 48, fontWeight: 700, textAlign: 'center', padding: 20 }}>{countdown}</div>
          )}
          {recorder && countdown === 0 && (
            <div>
              <video ref={previewRef} muted style={{ width: '100%', maxHeight: 240, background: '#000', display: 'block', marginBottom: 8 }} />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="badge" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
                  {paused ? 'Paused' : 'Recording'}
                </span>
                <span className="mono">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span>
                <button className="btn" onClick={() => (paused ? recorder.resume() : recorder.pause())}>
                  {paused ? 'Resume' : 'Pause'}
                </button>
                <button className="btn" onClick={() => { void recorder.discard(); setRecorder(null); if (source) void startRecording(source); }}>
                  Restart
                </button>
                <button className="btn danger" onClick={() => void stopAll(false)}>Discard</button>
                <button className="btn primary" onClick={() => void stopAll(true)}>Finish</button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="panel">
        <h3 style={{ marginBottom: 8 }}>Video library</h3>
        {videos.length === 0 && <p style={{ color: 'var(--ink-2)' }}>No recordings yet.</p>}
        {videos.length > 0 && (
          <table className="list">
            <thead>
              <tr><th /><th>Title</th><th>Duration</th><th>Size</th><th>Created</th><th /></tr>
            </thead>
            <tbody>
              {videos.map((v) => (
                <tr key={v.id} onClick={() => navigate(`/videos/${v.id}`)}>
                  <td style={{ width: 64 }}>
                    {v.thumbnail_path && (
                      <img
                        src={`${''}/api/videos/${v.id}/thumb${token ? `?token=${encodeURIComponent(token)}` : ''}`}
                        style={{ width: 56, display: 'block' }}
                        alt=""
                      />
                    )}
                  </td>
                  <td>{v.title}</td>
                  <td className="mono">{fmtDur(v.duration_ms)}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{(v.size_bytes / 1048576).toFixed(1)} MB</td>
                  <td>{new Date(v.created_at).toLocaleString()}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button className="btn small danger" onClick={() => void del(v)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
