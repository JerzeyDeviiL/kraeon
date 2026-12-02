import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';

interface PerGuide {
  id: string;
  title: string;
  views: number;
  uniques: number;
  avg_duration_ms: number | null;
  avg_max_step: number | null;
  steps: number;
}

interface Data {
  totals: { views: number; uniques: number | null; avg_max_step: number | null };
  per_guide: PerGuide[];
  series: { day: string; views: number }[];
  enabled: boolean;
}

const RANGES = [
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: 'All time', days: 0 },
];

export function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [sort, setSort] = useState<'views' | 'uniques' | 'avg'>('views');

  useEffect(() => {
    const from = days ? new Date(Date.now() - days * 86400_000).toISOString() : '1970-01-01';
    void api<Data>(`/api/analytics?from=${encodeURIComponent(from)}`)
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : 'Failed to load'));
  }, [days]);

  const sorted = useMemo(
    () =>
      [...(data?.per_guide ?? [])].sort((a, b) =>
        sort === 'views' ? b.views - a.views : sort === 'uniques' ? b.uniques - a.uniques : (b.avg_max_step ?? 0) - (a.avg_max_step ?? 0),
      ),
    [data, sort],
  );

  const chart = useMemo(() => {
    const s = data?.series ?? [];
    if (!s.length) return null;
    const W = 640;
    const H = 140;
    const pad = 24;
    const max = Math.max(...s.map((d) => d.views), 1);
    const pts = s.map((d, i) => [
      pad + (i / Math.max(s.length - 1, 1)) * (W - pad * 2),
      H - pad - (d.views / max) * (H - pad * 2),
    ]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    return (
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 140 }} role="img" aria-label="Views over time">
        <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} stroke="var(--line)" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth={2} />
        {pts.map((p, i) => (
          <circle key={i} cx={p[0]} cy={p[1]} r={3} fill="var(--accent)">
            <title>{`${s[i].day}: ${s[i].views} views`}</title>
          </circle>
        ))}
        <text x={pad} y={H - 6} fontSize={11} fill="var(--ink-3)">{s[0].day}</text>
        <text x={W - pad} y={H - 6} fontSize={11} fill="var(--ink-3)" textAnchor="end">{s[s.length - 1].day}</text>
        <text x={pad - 4} y={pad + 4} fontSize={11} fill="var(--ink-3)" textAnchor="end">{max}</text>
      </svg>
    );
  }, [data]);

  if (err) return <div className="page"><div className="error-box">{err}</div></div>;
  return (
    <div className="page">
      <div className="page-head" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <h1 style={{ flex: 1 }}>Analytics</h1>
        {RANGES.map((r) => (
          <button
            key={r.days}
            className={`btn small ${days === r.days ? 'primary' : ''}`}
            onClick={() => setDays(r.days)}
          >
            {r.label}
          </button>
        ))}
      </div>
      {!data ? (
        <div className="panel empty">Loading…</div>
      ) : !data.enabled ? (
        <div className="panel empty">Analytics are disabled in Settings.</div>
      ) : data.totals.views === 0 ? (
        <div className="panel empty">
          No views yet. Share a public guide link — views, unique visitors and completion will appear
          here.
        </div>
      ) : (
        <>
          <div className="stats-row" style={{ display: 'flex', gap: 16, marginBottom: 16 }}>
            <Stat label="Views" value={data.totals.views} />
            <Stat label="Unique viewers" value={data.totals.uniques ?? 0} />
            <Stat
              label="Avg steps reached"
              value={data.totals.avg_max_step ? data.totals.avg_max_step.toFixed(1) : '—'}
            />
          </div>
          <div className="panel" style={{ padding: 16, marginBottom: 16 }}>{chart}</div>
          <div className="panel" style={{ padding: 0 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--ink-3,#e5e0d5)' }}>
                  <Th>Guide</Th>
                  <Th onClick={() => setSort('views')}>Views ↓</Th>
                  <Th onClick={() => setSort('uniques')}>Unique</Th>
                  <Th onClick={() => setSort('avg')}>Avg steps</Th>
                  <Th>Avg time</Th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((g) => (
                  <tr key={g.id} style={{ borderBottom: '1px solid var(--line-soft)' }}>
                    <Td>{g.title}</Td>
                    <Td>{g.views}</Td>
                    <Td>{g.uniques}</Td>
                    <Td>
                      {g.avg_max_step ? g.avg_max_step.toFixed(1) : '—'}
                      {g.steps ? ` / ${g.steps}` : ''}
                    </Td>
                    <Td>{g.avg_duration_ms ? `${Math.round(g.avg_duration_ms / 1000)}s` : '—'}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="panel" style={{ padding: 16, flex: 1 }}>
      <div className="muted" style={{ fontSize: 12 }}>{label}</div>
      <div style={{ fontSize: 28, fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{value}</div>
    </div>
  );
}

function Th({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) {
  return (
    <th
      onClick={onClick}
      style={{ padding: '10px 12px', fontSize: 12, color: 'var(--ink-2,#666)', cursor: onClick ? 'pointer' : 'default' }}
    >
      {children}
    </th>
  );
}
function Td({ children }: { children: React.ReactNode }) {
  return <td style={{ padding: '10px 12px' }}>{children}</td>;
}
