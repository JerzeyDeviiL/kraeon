import { useEffect, useRef, useState } from 'react';
import { runExport, type ExportKind, type ExportProgress } from '../lib/exports';
import { api } from '../api/client';

const ITEMS: { kind: ExportKind; label: string }[] = [
  { kind: 'pdf', label: 'PDF document' },
  { kind: 'html', label: 'HTML (self-contained)' },
  { kind: 'markdown', label: 'Markdown (.zip)' },
  { kind: 'screenshots', label: 'Screenshots (.zip)' },
  { kind: 'gif', label: 'Animated GIF' },
  { kind: 'video', label: 'Slideshow video' },
  { kind: 'magic', label: 'Magic Copy' },
  { kind: 'copymd', label: 'Copy as Markdown' },
];

export function ExportMenu({ guideId }: { guideId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [msg, setMsg] = useState('');
  const cancelledRef = useRef(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const push = async (provider: 'notion' | 'confluence') => {
    setOpen(false);
    setBusy(true);
    setMsg('');
    try {
      const r = await window.kraeon!.integrationPush(guideId, provider);
      setMsg(r.ok ? `Pushed to ${provider === 'notion' ? 'Notion' : 'Confluence'}: ${r.url}` : r.error ?? 'Push failed');
    } finally {
      setBusy(false);
    }
  };

  const run = async (kind: ExportKind) => {
    setOpen(false);
    setBusy(true);
    setMsg('');
    cancelledRef.current = false;
    setProgress({ phase: 'Preparing…', fraction: 0 });
    try {
      const { settings } = await api<{ settings: Record<string, string> }>('/api/settings');
      const r = await runExport(kind, guideId, {
        gifSecs: Number(settings['export.gifSecs'] ?? 3) || 3,
        videoSecs: Number(settings['export.videoSecs'] ?? 4) || 4,
        pdfPageSize: settings['export.pdfPageSize'] ?? 'A4',
        onProgress: setProgress,
        cancelled: () => cancelledRef.current,
      });
      setMsg(r.message);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Export failed.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <div className="export-menu" ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <button className="btn small" disabled={busy} onClick={() => setOpen((o) => !o)}>
        {busy ? 'Exporting…' : 'Export ▾'}
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute', right: 0, top: '110%', zIndex: 60, minWidth: 200,
            background: 'var(--panel)', border: '1px solid var(--line)',
            borderRadius: 'var(--radius-panel)', boxShadow: 'var(--shadow)', padding: 4,
          }}
        >
          {ITEMS.map((it) => (
            <button
              key={it.kind}
              role="menuitem"
              className="menu-item"
              style={{
                display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px',
                background: 'none', border: 'none', cursor: 'pointer', font: 'inherit',
                fontSize: 13, color: 'var(--ink)',
              }}
              onClick={() => void run(it.kind)}
            >
              {it.label}
            </button>
          ))}
          {window.kraeon?.integrationPush && (
            <>
              <div style={{ borderTop: '1px solid var(--line-soft)', margin: '4px 0' }} />
              {(['notion', 'confluence'] as const).map((p) => (
                <button
                  key={p}
                  role="menuitem"
                  className="menu-item"
                  style={{
                    display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px',
                    background: 'none', border: 'none', cursor: 'pointer', font: 'inherit',
                    fontSize: 13, color: 'var(--ink)',
                  }}
                  onClick={() => void push(p)}
                >
                  Push to {p === 'notion' ? 'Notion' : 'Confluence'}
                </button>
              ))}
            </>
          )}
        </div>
      )}
      {busy && progress && (
        <div style={{ position: 'absolute', right: 0, top: '110%', zIndex: 60, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 'var(--radius-panel)', boxShadow: 'var(--shadow)', padding: 10, minWidth: 240 }}>
          <div style={{ fontSize: 12, marginBottom: 6 }}>{progress.phase}</div>
          <div style={{ height: 6, background: 'var(--sunk)', borderRadius: 3, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${Math.round(progress.fraction * 100)}%`, background: 'var(--accent)' }} />
          </div>
          <button className="btn small" style={{ marginTop: 8 }} onClick={() => { cancelledRef.current = true; }}>
            Cancel
          </button>
        </div>
      )}
      {msg && <span style={{ marginLeft: 8, fontSize: 12 }}>{msg}</span>}
    </div>
  );
}
