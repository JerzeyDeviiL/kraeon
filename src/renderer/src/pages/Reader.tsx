import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Pencil } from 'lucide-react';
import { ExportMenu } from '../components/ExportMenu';
import { ShareDialog } from '../components/ShareDialog';
import type { ClickData, Guide, Step, StepBranch } from '../../../shared/types';
import { parseAnnotations, parseCrop } from '../../../shared/annotations';
import { api } from '../api/client';
import { useAuth } from '../api/hooks';
import { TitleBlock } from '../components/TitleBlock';
import { StepCallout, RevisionMark } from '../components/StepCallout';
import { StepImage } from '../components/StepImage';
import { sanitizeHtml } from '../../../shared/exportHtml.js';

// Clean "step-by-step written guide" output view (measure 65-75ch).
export function ReaderPage() {
  const { id } = useParams<{ id: string }>();
  const { workspace } = useAuth();
  const navigate = useNavigate();
  const [guide, setGuide] = useState<Guide | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [branches, setBranches] = useState<StepBranch[]>([]);
  // chosen path per decision step; null = not chosen yet
  const [choices, setChoices] = useState<Record<string, string | null>>({});
  const [showAll, setShowAll] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const [{ guide: g }, { steps: s, branches: b }] = await Promise.all([
          api<{ guide: Guide }>(`/api/guides/${id}`),
          api<{ steps: Step[]; branches: StepBranch[] }>(`/api/guides/${id}/steps`),
        ]);
        setGuide(g);
        setSteps(s);
        setBranches(b);
      } catch (e) {
        setErr((e as Error).message);
      }
    })();
  }, [id]);

  // Record a view (duration + furthest step) for analytics.
  const startRef = useRef(Date.now());
  const maxStepRef = useRef(0);
  useEffect(() => {
    startRef.current = Date.now();
    const obs = new IntersectionObserver((en) => {
      en.forEach((e) => {
        const n = Number((e.target as HTMLElement).dataset.stepN ?? 0);
        if (e.isIntersecting) maxStepRef.current = Math.max(maxStepRef.current, n);
      });
    }, { threshold: 0.4 });
    const t = setTimeout(() => document.querySelectorAll('.read-step[data-step-n]').forEach((el) => obs.observe(el)), 400);
    return () => {
      clearTimeout(t);
      obs.disconnect();
      if (!id) return;
      const payload = { guide_id: id, duration_ms: Date.now() - startRef.current, max_step: maxStepRef.current };
      if (navigator.sendBeacon)
        navigator.sendBeacon('/api/analytics/view', new Blob([JSON.stringify(payload)], { type: 'application/json' }));
      else void api('/api/analytics/view', { method: 'POST', body: payload }).catch(() => {});
    };
  }, [id]);

  if (err) {
    return (
      <div className="page">
        <div className="panel error-box">Could not open this guide: {err}</div>
      </div>
    );
  }
  if (!guide || !steps) {
    return (
      <div className="page">
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    );
  }

  const mainSteps = steps.filter((st) => !st.parent_step_id);
  const branchSteps = (decisionId: string, key: string) =>
    steps
      .filter((st) => st.parent_step_id === decisionId && st.branch_key === key)
      .sort((a, b) => a.position - b.position);

  const renderStep = (s: Step, label: string) => {
    const click = s.click_json ? (JSON.parse(s.click_json) as ClickData) : null;
    const zoom = s.zoom_json
      ? (JSON.parse(s.zoom_json) as { x: number; y: number; w: number; h: number; enabled?: boolean })
      : null;
    if (s.kind === 'heading') {
      return (
        <h2 key={s.id} style={{ marginTop: 34 }}>
          {s.title}
        </h2>
      );
    }
    const decisionBranches =
      s.kind === 'decision'
        ? branches
            .filter((b) => b.decision_step_id === s.id)
            .sort((a, b) => a.position - b.position)
        : [];
    const chosen = choices[s.id];
    return (
      <div className="read-step" data-step-n={label} key={s.id}>
        <StepCallout number={label} sub={s.branch_key ?? '-'} />
        <div className="body">
          <h3>
            {s.title || 'Untitled'} <RevisionMark revision={s.revision} />
          </h3>
          {s.kind === 'tip' && <p style={{ color: 'var(--green)' }}>Tip</p>}
          {s.kind === 'alert' && <p style={{ color: 'var(--amber)' }}>Note</p>}
          {s.image_id && (
            <StepImage
              imageId={s.image_id}
              zoom={zoom}
              crop={parseCrop(s.crop_json)}
              annotations={parseAnnotations(s.annotations_json)}
              click={click}
              number={label}
              sub={s.branch_key ?? '-'}
              alt={s.title}
            />
          )}
          <div className="prose" dangerouslySetInnerHTML={{ __html: sanitizeHtml(s.body_html) }} />
          {s.kind === 'decision' && decisionBranches.length > 0 && (
            <div className="decision-block">
              <div className="decision-choices" role="group" aria-label="Choose a path">
                {decisionBranches.map((b) => (
                  <button
                    key={b.id}
                    className={`btn small${chosen === b.branch_key ? ' primary' : ''}`}
                    onClick={() =>
                      setChoices((c) => ({ ...c, [s.id]: c[s.id] === b.branch_key ? null : b.branch_key }))
                    }
                  >
                    {b.branch_key} · {b.label || `Path ${b.branch_key}`}
                  </button>
                ))}
              </div>
              {(showAll ? decisionBranches : decisionBranches.filter((b) => b.branch_key === chosen)).map(
                (b) => (
                  <div className="decision-path" key={b.id}>
                    <div className="decision-path-label">
                      Path {b.branch_key}
                      {b.label ? ` — ${b.label}` : ''}
                    </div>
                    {branchSteps(s.id, b.branch_key).map((bs, bi) =>
                      renderStep(bs, `${b.branch_key}${bi + 1}`),
                    )}
                    {b.ends_with === 'end' && (
                      <p className="decision-end mono">End of guide on path {b.branch_key}.</p>
                    )}
                  </div>
                ),
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="reader">
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginBottom: 16 }}>
        {branches.length > 0 && (
          <button className="btn small" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show my path' : 'Show all paths'}
          </button>
        )}
        <button className="btn small" onClick={() => navigate(`/guides/${id}/edit`)}>
          <Pencil size={13} strokeWidth={1.5} /> Edit
        </button>
        <ExportMenu guideId={id!} />
        <button className="btn small" onClick={() => setShareOpen(true)}>
          Share
        </button>
      </div>
      <TitleBlock guide={guide} workspaceName={workspace?.name} />
      {guide.description && <p style={{ color: 'var(--ink-2)' }}>{guide.description}</p>}
      {mainSteps.length === 0 && <div className="panel empty">This guide has no steps yet.</div>}
      {mainSteps.map((s, i) => renderStep(s, String(i + 1)))}

      {shareOpen && guide && (
        <ShareDialog
          guide={guide}
          workspaceId={guide.workspace_id}
          onClose={() => setShareOpen(false)}
          onGuide={setGuide}
        />
      )}
    </div>
  );
}
