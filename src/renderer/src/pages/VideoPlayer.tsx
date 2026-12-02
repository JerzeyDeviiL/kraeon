import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Guide, Video } from '../../../shared/types';
import { api, apiUrl, getToken } from '../api/client';
import { useAuth } from '../api/hooks';
import { grayDownscale, frameDiff, findCuts } from '../../../shared/sceneDetect';
import { saveBlobShim } from '../lib/download';

function fmtMs(ms: number): string {
  const s = ms / 1000;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.round((s % 1) * 10))}`;
}

interface Candidate {
  timeSec: number;
  thumb: string;
  checked: boolean;
}

export function VideoPlayerPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { workspace } = useAuth();
  const [video, setVideo] = useState<Video | null>(null);
  const [src, setSrc] = useState('');
  const [title, setTitle] = useState('');
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState<number | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [stepGuide, setStepGuide] = useState<'new' | string>('new');
  const [newTitle, setNewTitle] = useState('');
  const [pos, setPos] = useState<'end' | 'start'>('end');
  const [threshold, setThreshold] = useState(8);
  const [minGap, setMinGap] = useState(2);
  const [detecting, setDetecting] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const grabRef = useRef<HTMLVideoElement | null>(null);

  // A detached <video> for frame grabs — the visible one may render to a
  // compositor overlay which drawImage reads back as black.
  const grabber = async (): Promise<HTMLVideoElement | null> => {
    if (grabRef.current) return grabRef.current;
    if (!src) return null;
    const v = document.createElement('video');
    v.muted = true;
    v.src = src;
    await new Promise<void>((res) => {
      v.onloadedmetadata = () => res();
      v.onerror = () => res();
      setTimeout(res, 5000);
    });
    if (!v.videoWidth) return null;
    grabRef.current = v;
    return v;
  };

  useEffect(() => {
    void (async () => {
      const { video } = await api<{ video: Video }>(`/api/videos/${id}`);
      setVideo(video);
      setTitle(video.title);
      setTrimStart(video.trim_start_ms / 1000);
      setTrimEnd(video.trim_end_ms != null ? video.trim_end_ms / 1000 : null);
      const t = getToken();
      setSrc(await apiUrl(`/api/videos/${id}/file${t ? `?token=${encodeURIComponent(t)}` : ''}`));
    })();
  }, [id]);

  useEffect(() => {
    if (!workspace) return;
    void api<{ guides: Guide[] }>(`/api/guides?workspace_id=${workspace.id}`).then((g) =>
      setGuides(g.guides),
    );
  }, [workspace]);

  const save = async (patch: Record<string, unknown>) => {
    const { video } = await api<{ video: Video }>(`/api/videos/${id}`, {
      method: 'PATCH',
      body: patch,
    });
    setVideo(video);
  };

  const duration = () => {
    const v = videoRef.current;
    if (v && isFinite(v.duration) && v.duration > 0) return v.duration;
    if (v?.seekable?.length) {
      try { const e = v.seekable.end(v.seekable.length - 1); if (isFinite(e)) return e; } catch { /* noop */ }
    }
    return (video?.duration_ms ?? 0) / 1000;
  };

  // MediaRecorder-produced webms have no duration metadata; Chrome learns the
  // true duration by seeking past the end.
  const probeDuration = async (): Promise<number> => {
    const v = videoRef.current;
    if (!v) return 0;
    const d0 = duration();
    if (d0 > 0) return d0;
    await new Promise<void>((res) => {
      const to = setTimeout(res, 3000);
      const on = () => { v.removeEventListener('durationchange', on); clearTimeout(to); res(); };
      v.addEventListener('durationchange', on);
      v.currentTime = 1e7;
    });
    return duration();
  };

  const grabFrame = async (atSec?: number): Promise<Blob | null> => {
    const v = await grabber();
    if (!v) return null;
    const t = atSec ?? videoRef.current?.currentTime ?? 0;
    await new Promise<void>((res) => {
      const to = setTimeout(res, 3000);
      const on = () => { v.removeEventListener('seeked', on); clearTimeout(to); res(); };
      v.addEventListener('seeked', on);
      v.currentTime = t;
    });
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    return new Promise((res) => c.toBlob((b) => res(b), 'image/png'));
  };

  const ensureGuide = async (): Promise<string> => {
    if (stepGuide !== 'new') return stepGuide;
    if (!newTitle.trim()) throw new Error('Name the new guide.');
    const { guide } = await api<{ guide: Guide }>(`/api/guides`, {
      method: 'POST',
      body: { workspaceId: workspace!.id, title: newTitle.trim() },
    });
    return guide.id;
  };

  const addFrameAsStep = async () => {
    setErr(''); setBusy('Adding step…');
    try {
      const gid = await ensureGuide();
      const insertIndex = pos === 'start' ? 0 : undefined;
      const { step } = await api<{ step: { id: string } }>(`/api/guides/${gid}/steps`, {
        method: 'POST',
        body: { title: `Step at ${fmtMs((videoRef.current?.currentTime ?? 0) * 1000)}`, index: insertIndex },
      });
      const blob = await grabFrame();
      if (!blob) throw new Error('Could not grab frame.');
      const fd = new FormData();
      fd.set('stepId', step.id);
      fd.set('file', blob, 'frame.png');
      const res = await fetch(await apiUrl('/api/images'), {
        method: 'POST',
        headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
        credentials: 'include',
        body: fd,
      });
      if (!res.ok) throw new Error('Frame upload failed.');
      setBusy('');
      navigate(`/guides/${gid}/edit`);
    } catch (e) {
      setErr((e as Error).message); setBusy('');
    }
  };

  const detect = async () => {
    const v = await grabber();
    if (!v) { setErr('Video is still loading.'); return; }
    setDetecting(true); setCandidates([]); setErr('');
    try {
      const dur = await probeDuration();
      if (!dur) throw new Error('Could not determine video duration.');
      const sampleEvery = 0.5;
      const TW = 96, TH = 54;
      const c = document.createElement('canvas');
      c.width = TW; c.height = TH;
      const g = c.getContext('2d')!;
      const frames: Uint8Array[] = [];
      const times: number[] = [];
      for (let t = 0; t < dur; t += sampleEvery) {
        await new Promise<void>((res) => {
          const to = setTimeout(res, 3000);
          const on = () => { v.removeEventListener('seeked', on); clearTimeout(to); res(); };
          v.addEventListener('seeked', on);
          v.currentTime = t;
        });
        g.drawImage(v, 0, 0, TW, TH);
        frames.push(grayDownscale(g.getImageData(0, 0, TW, TH).data, TW, TH, TW, TH));
        times.push(t);
      }
      const diffs = frames.slice(1).map((f, i) => frameDiff(frames[i], f));
      const cuts = findCuts(diffs, threshold, Math.max(1, Math.round(minGap / sampleEvery)));
      const out: Candidate[] = [];
      for (const cut of cuts) {
        const t = times[cut.index] ?? times[times.length - 1];
        const thumbC = document.createElement('canvas');
        thumbC.width = 160;
        thumbC.height = Math.round((160 / v.videoWidth) * v.videoHeight) || 90;
        await new Promise<void>((res) => {
          const on = () => { v.removeEventListener('seeked', on); res(); };
          v.addEventListener('seeked', on);
          v.currentTime = t;
        });
        thumbC.getContext('2d')!.drawImage(v, 0, 0, thumbC.width, thumbC.height);
        out.push({ timeSec: t, thumb: thumbC.toDataURL(), checked: true });
      }
      setCandidates(out);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setDetecting(false);
    }
  };

  const createSteps = async () => {
    setErr(''); setBusy('Creating steps…');
    try {
      const gid = await ensureGuide();
      const chosen = candidates.filter((c) => c.checked);
      const v = videoRef.current!;
      for (let i = 0; i < chosen.length; i++) {
        const { step } = await api<{ step: { id: string } }>(`/api/guides/${gid}/steps`, {
          method: 'POST',
          body: { title: `Step ${i + 1}` },
        });
        const blob = await grabFrame(chosen[i].timeSec);
        if (blob) {
          const fd = new FormData();
          fd.set('stepId', step.id);
          fd.set('file', blob, 'frame.png');
          await fetch(await apiUrl('/api/images'), {
            method: 'POST',
            headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
            credentials: 'include',
            body: fd,
          });
        }
      }
      void v;
      setBusy('');
      navigate(`/guides/${gid}/edit`);
    } catch (e) {
      setErr((e as Error).message); setBusy('');
    }
  };

  const download = async () => {
    // Trim is applied by re-encoding the trimmed range in realtime; if the
    // trimmed range equals the full duration we just download the file.
    setBusy('Preparing download…');
    const v = videoRef.current!;
    const t0 = trimStart, t1 = trimEnd ?? duration();
    if (t0 <= 0.05 && t1 >= duration() - 0.05) {
      const res = await fetch(src);
      const buf = new Uint8Array(await res.arrayBuffer());
      await saveBlobShim(`${title || 'video'}.webm`, buf, 'WebM video', 'webm');
      setBusy('');
      return;
    }
    // realtime re-record of the trimmed range (video track; no audio mixing)
    const stream = (v as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream?.();
    if (!stream) {
      const res = await fetch(src);
      const buf = new Uint8Array(await res.arrayBuffer());
      await saveBlobShim(`${title || 'video'}-untrimmed.webm`, buf, 'WebM video', 'webm');
      setBusy('');
      setErr('Trim re-encode is not supported here — downloaded the full recording.');
      return;
    }
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise<void>((r) => { rec.onstop = () => r(); });
    v.currentTime = t0;
    await new Promise<void>((r) => {
      const on = () => { v.removeEventListener('seeked', on); r(); };
      v.addEventListener('seeked', on);
    });
    rec.start(500);
    void v.play();
    await new Promise<void>((r) => {
      const check = setInterval(() => {
        if (v.currentTime >= t1 || v.ended) { clearInterval(check); v.pause(); r(); }
      }, 100);
    });
    rec.stop();
    await stopped;
    const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    await saveBlobShim(`${title || 'video'}-trimmed.webm`, buf, 'WebM video', 'webm');
    setBusy('');
  };

  if (!video) return <div className="page"><p>Loading…</p></div>;
  const dur = duration();

  return (
    <div className="page">
      <div className="page-head" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button className="btn small" onClick={() => navigate('/capture')}>← Library</button>
        <input
          className="input" style={{ flex: 1, fontSize: 18, fontWeight: 700 }}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => void save({ title })}
        />
        <button className="btn" onClick={() => void download()}>Download</button>
        <button
          className="btn danger"
          onClick={() => {
            if (confirm(`Delete "${video.title}"?`)) {
              void api(`/api/videos/${id}`, { method: 'DELETE' }).then(() => navigate('/capture'));
            }
          }}
        >Delete</button>
      </div>
      {err && <div className="error-box" style={{ padding: 8, marginBottom: 8 }}>{err}</div>}
      {busy && <p>{busy}</p>}

      <div className="panel" style={{ marginBottom: 16 }}>
        <video ref={videoRef} src={src} controls style={{ width: '100%', maxHeight: 480, background: '#000' }} />
        <div className="form-row" style={{ marginTop: 12 }}>
          <span className="k" style={{ alignSelf: 'center' }}>Trim</span>
          <label className="field" style={{ margin: 0 }}>
            <span>Start (s)</span>
            <input className="input" type="number" step={0.1} min={0} value={trimStart} style={{ width: 80 }}
              onChange={(e) => setTrimStart(Math.max(0, Number(e.target.value)))} />
          </label>
          <label className="field" style={{ margin: 0 }}>
            <span>End (s)</span>
            <input className="input" type="number" step={0.1} min={0} value={trimEnd ?? Math.round(dur * 10) / 10} style={{ width: 80 }}
              onChange={(e) => setTrimEnd(Math.max(0, Number(e.target.value)))} />
          </label>
          <button className="btn small" onClick={() => void save({ trimStartMs: trimStart * 1000, trimEndMs: (trimEnd ?? dur) * 1000 })}>
            Save trim
          </button>
          <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>(non-destructive; applied on download)</span>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 16 }}>
        <h3 style={{ marginBottom: 8 }}>Create steps from this video</h3>
        <div className="form-row" style={{ marginBottom: 12 }}>
          <label className="field" style={{ margin: 0 }}>
            <span>Add steps to</span>
            <select className="input" style={{ width: 240 }} value={stepGuide}
              onChange={(e) => setStepGuide(e.target.value)}>
              <option value="new">New guide…</option>
              {guides.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </label>
          {stepGuide === 'new' && (
            <label className="field" style={{ margin: 0 }}>
              <span>Guide title</span>
              <input className="input" style={{ width: 220 }} placeholder="Guide title"
                value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
            </label>
          )}
          {stepGuide !== 'new' && (
            <label className="field" style={{ margin: 0 }}>
              <span>Insert</span>
              <select className="input" style={{ width: 160 }} value={pos} onChange={(e) => setPos(e.target.value as 'end' | 'start')}>
                <option value="end">Insert at end</option>
                <option value="start">Insert at start</option>
              </select>
            </label>
          )}
          <button className="btn" onClick={() => void addFrameAsStep()}>Add step from this frame</button>
        </div>
        <div className="form-row">
          <label className="field" style={{ margin: 0 }}>
            <span>Threshold</span>
            <input className="input" type="number" min={1} max={255} value={threshold} style={{ width: 70 }}
              onChange={(e) => setThreshold(Number(e.target.value))} />
          </label>
          <label className="field" style={{ margin: 0 }}>
            <span>Min interval (s)</span>
            <input className="input" type="number" min={0.5} step={0.5} value={minGap} style={{ width: 70 }}
              onChange={(e) => setMinGap(Number(e.target.value))} />
          </label>
          <button className="btn" disabled={detecting} onClick={() => void detect()}>
            {detecting ? 'Detecting…' : 'Detect steps automatically'}
          </button>
          {candidates.length > 0 && (
            <button className="btn primary" disabled={!!busy} onClick={() => void createSteps()}>
              Create {candidates.filter((c) => c.checked).length} steps
            </button>
          )}
        </div>
        {candidates.length > 0 && (
          <div style={{ display: 'flex', gap: 8, overflowX: 'auto', padding: '10px 0' }}>
            {candidates.map((c, i) => (
              <label key={i} style={{ flex: 'none', textAlign: 'center', fontSize: 11 }}>
                <img src={c.thumb} style={{ width: 160, display: 'block', border: c.checked ? '2px solid var(--cobalt)' : '1px solid var(--rail)' }} alt="" />
                <input type="checkbox" checked={c.checked}
                  onChange={(e) => setCandidates((cs) => cs.map((x, j) => j === i ? { ...x, checked: e.target.checked } : x))} />
                {' '}{c.timeSec.toFixed(1)}s
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
