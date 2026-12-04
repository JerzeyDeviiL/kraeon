import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Check, CircleAlert, CircleDot, GripVertical, ImagePlus, PenLine, Plus, Split, Trash2, Type, Lightbulb } from 'lucide-react';
import type { ClickData, Guide, Step, StepBranch, StepKind } from '../../../shared/types';
import {
  hasPrivacyAnnotation,
  parseAnnotations,
  parseCrop,
  type Annotation,
  type CropRect,
} from '../../../shared/annotations';
import { api, getToken, imageUrl } from '../api/client';
import { renderAnnotatedImage } from '../lib/annotate';
import { scanGuide } from '../lib/piiQueue';
import { StepCallout, RevisionMark } from '../components/StepCallout';
import { StepImage } from '../components/StepImage';
import { AnnotationEditor } from '../components/AnnotationEditor';
import { RichText } from '../components/RichText';
import { Dialog } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { ShareDialog } from '../components/ShareDialog';

const KINDS: { kind: StepKind; label: string; icon: ReactNode }[] = [
  { kind: 'step', label: 'Step', icon: <Check size={13} strokeWidth={1.5} /> },
  { kind: 'heading', label: 'Heading', icon: <Type size={13} strokeWidth={1.5} /> },
  { kind: 'tip', label: 'Tip', icon: <Lightbulb size={13} strokeWidth={1.5} /> },
  { kind: 'alert', label: 'Alert', icon: <CircleAlert size={13} strokeWidth={1.5} /> },
  { kind: 'decision', label: 'Decision', icon: <Split size={13} strokeWidth={1.5} /> },
];

type SaveState = 'saved' | 'saving' | 'error';

export function EditorPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [guide, setGuide] = useState<Guide | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [branches, setBranches] = useState<StepBranch[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [save, setSave] = useState<SaveState>('saved');
  const [deletingStep, setDeletingStep] = useState<Step | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const guideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Map<string, Partial<Step>>>(new Map());
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const load = useCallback(async () => {
    try {
      const [{ guide: g }, { steps: s, branches: b }] = await Promise.all([
        api<{ guide: Guide }>(`/api/guides/${id}`),
        api<{ steps: Step[]; branches: StepBranch[] }>(`/api/guides/${id}/steps`),
      ]);
      setGuide(g);
      setSteps(s);
      setBranches(b);
      setSelectedId((cur) => cur ?? s[0]?.id ?? null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    void load();
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (guideTimer.current) clearTimeout(guideTimer.current);
    };
  }, [load]);

  // Debounced autosave: batches queued step patches.
  const queueStepSave = useCallback((stepId: string, patch: Partial<Step>) => {
    pending.current.set(stepId, { ...pending.current.get(stepId), ...patch });
    setSave('saving');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      const batch = [...pending.current.entries()];
      pending.current.clear();
      try {
        await Promise.all(
          batch.map(([sid, p]) => api(`/api/steps/${sid}`, { method: 'PATCH', body: p })),
        );
        setSave('saved');
      } catch {
        setSave('error');
      }
    }, 600);
  }, []);

  const patchLocal = (stepId: string, patch: Partial<Step>) => {
    setSteps((s) => s?.map((st) => (st.id === stepId ? { ...st, ...patch } : st)) ?? s);
    queueStepSave(stepId, patch);
  };

  const addStep = async (
    kind: StepKind,
    index?: number,
    branch?: { parentStepId: string; branchKey: string },
  ) => {
    const res = await api<{ step: Step }>(`/api/guides/${id}/steps`, {
      method: 'POST',
      body: { kind, index, ...branch },
    });
    if (branch) {
      await load(); // branch positions are container-scoped; refetch keeps order right
    } else {
      setSteps((s) => {
        const next = [...(s ?? [])];
        next.splice(res.step.position, 0, res.step);
        return next;
      });
    }
    setSelectedId(res.step.id);
  };

  const reorderBranchSteps = async (
    decisionId: string,
    branchKey: string,
    ordered: Step[],
  ) => {
    setSteps((s) => {
      const others = (s ?? []).filter(
        (st) => !(st.parent_step_id === decisionId && st.branch_key === branchKey),
      );
      return [...others, ...ordered.map((st, i) => ({ ...st, position: i }))];
    });
    setSave('saving');
    try {
      await api(`/api/guides/${id}/steps/order`, {
        method: 'PUT',
        body: { ids: ordered.map((s) => s.id) },
      });
      setSave('saved');
    } catch {
      setSave('error');
    }
  };

  const onDragEnd = async (e: DragEndEvent) => {
    if (!steps || e.active.id === e.over?.id) return;
    const oldIdx = steps.findIndex((s) => s.id === e.active.id);
    const newIdx = steps.findIndex((s) => s.id === e.over!.id);
    const next = arrayMove(steps, oldIdx, newIdx).map((s, i) => ({ ...s, position: i }));
    setSteps(next);
    setSave('saving');
    try {
      await api(`/api/guides/${id}/steps/order`, {
        method: 'PUT',
        body: { ids: next.map((s) => s.id) },
      });
      setSave('saved');
    } catch {
      setSave('error');
    }
  };

  const removeStep = async () => {
    if (!deletingStep) return;
    await api(`/api/steps/${deletingStep.id}`, { method: 'DELETE' });
    setSteps((s) => s?.filter((st) => st.id !== deletingStep.id) ?? null);
    if (selectedId === deletingStep.id) setSelectedId(null);
    setDeletingStep(null);
  };

  // Publish runs pending PII scans first so nothing sensitive ships un-blurred.
  const [publishing, setPublishing] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const publish = async () => {
    setPublishing(true);
    try {
      await scanGuide(id!);
      await patchGuide({ status: 'published' });
      await load();
    } finally {
      setPublishing(false);
    }
  };

  const patchGuide = async (patch: Partial<Guide>) => {
    setGuide((g) => (g ? { ...g, ...patch } : g));
    setSave('saving');
    try {
      const res = await api<{ guide: Guide }>(`/api/guides/${id}`, { method: 'PATCH', body: patch });
      setGuide(res.guide);
      setSave('saved');
    } catch {
      setSave('error');
    }
  };

  // "Capture more steps" — desktop capture into this guide after the selected step
  const captureMore = async () => {
    if (!window.kraeon || !guide) return;
    const { session } = await api<{ session: { id: string } }>('/api/capture/sessions', {
      method: 'POST',
      body: {
        workspaceId: guide.workspace_id,
        guideId: id,
        source: 'desktop',
        insertAfterStepId: selectedId ?? undefined,
      },
    });
    const serverUrl = await window.kraeon.serverUrl();
    await window.kraeon.capture.start({
      sessionId: session.id,
      token: getToken()!,
      serverUrl,
    });
  };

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

  const selected = steps.find((s) => s.id === selectedId) ?? null;
  const mainSteps = steps.filter((s) => !s.parent_step_id);

  return (
    <div className="editor-wrap">
      <div className="step-rail">
        <div className="steps-head">
          <span>Steps</span>
          <span className={`save-state ${save}`}>
            {save === 'saving' ? 'Saving…' : save === 'saved' ? 'Saved' : 'Save failed — retrying on next edit'}
          </span>
        </div>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={mainSteps.map((s) => s.id)} strategy={verticalListSortingStrategy}>
            {mainSteps.map((s, i) => (
              <div key={s.id}>
                <SortableStepItem
                  step={s}
                  number={i + 1}
                  tab={STEP_TAB_COLORS[i % STEP_TAB_COLORS.length]}
                  selected={s.id === selectedId}
                  onSelect={() => setSelectedId(s.id)}
                />
                {s.kind === 'decision' && (
                  <BranchRail
                    decision={s}
                    branches={branches.filter((b) => b.decision_step_id === s.id)}
                    steps={steps}
                    selectedId={selectedId}
                    onSelect={setSelectedId}
                    onReorder={reorderBranchSteps}
                    onAddStep={(bk) => void addStep('step', undefined, { parentStepId: s.id, branchKey: bk })}
                  />
                )}
              </div>
            ))}
          </SortableContext>
        </DndContext>
        {mainSteps.length === 0 && (
          <div className="empty" style={{ padding: 20 }}>
            No steps yet — add one below.
          </div>
        )}
        <div style={{ padding: '10px 8px' }}>
          <button className="btn small" style={{ width: '100%' }} onClick={() => void addStep('step')}>
            <Plus size={13} strokeWidth={1.5} /> Add step
          </button>
        </div>
      </div>

      <div className="editor-main">
        <div className="editor-canvas">
          <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', marginBottom: 4 }}>
            <input
              className="title-input"
              style={{ fontSize: 28 }}
              value={guide.title}
              onChange={(e) => {
                const v = e.target.value;
                setGuide((g) => (g ? { ...g, title: v } : g));
                if (guideTimer.current) clearTimeout(guideTimer.current);
                guideTimer.current = setTimeout(() => void patchGuide({ title: v }), 600);
              }}
              aria-label="Guide title"
            />
          </div>
          <input
            className="input"
            style={{ marginBottom: 8 }}
            placeholder="Description (optional)"
            value={guide.description}
            onChange={(e) => {
              const v = e.target.value;
              setGuide((g) => (g ? { ...g, description: v } : g));
              if (guideTimer.current) clearTimeout(guideTimer.current);
              guideTimer.current = setTimeout(() => void patchGuide({ description: v }), 600);
            }}
          />
          <div style={{ display: 'flex', gap: 8, marginBottom: 20, alignItems: 'center' }}>
            <span className={`badge ${guide.status}`}>{guide.status}</span>
            <span className="mono" style={{ color: 'var(--ink-2)', fontSize: 12 }}>
              rev {guide.revision}
            </span>
            <span style={{ flex: 1 }} />
            {guide.status === 'draft' ? (
              <button className="btn small" disabled={publishing} onClick={() => void publish()}>
                {publishing ? 'Scanning for sensitive data…' : 'Publish'}
              </button>
            ) : (
              <button className="btn small" onClick={() => void patchGuide({ status: 'draft' })}>
                Unpublish
              </button>
            )}
            <button className="btn small" onClick={() => navigate(`/guides/${id}`)}>
              Reading view
            </button>
            <ExportMenu guideId={id!} />
            <button className="btn small" onClick={() => setShareOpen(true)}>
              Share
            </button>
            {window.kraeon && (
              <button className="btn small" onClick={() => void captureMore()}>
                <CircleDot size={13} strokeWidth={1.5} /> Capture more steps
              </button>
            )}
          </div>

          {selected ? (
            <StepEditor
              key={selected.id}
              step={selected}
              number={
                selected.parent_step_id
                  ? `${selected.branch_key}${selected.position + 1}`
                  : mainSteps.indexOf(selected) + 1
              }
              branches={selected.kind === 'decision' ? branches.filter((b) => b.decision_step_id === selected.id) : []}
              onBranchesChange={() => void load()}
              onPatch={(p) => patchLocal(selected.id, p)}
              onDelete={() => setDeletingStep(selected)}
              onInsertBelow={() =>
                void addStep(
                  'step',
                  selected.position + 1,
                  selected.parent_step_id
                    ? { parentStepId: selected.parent_step_id, branchKey: selected.branch_key! }
                    : undefined,
                )
              }
            />
          ) : (
            <div className="panel empty">Select a step on the left, or add a new one.</div>
          )}
        </div>
      </div>

      {deletingStep && (
        <Dialog
          title="Delete step"
          onClose={() => setDeletingStep(null)}
          actions={
            <>
              <button className="btn" onClick={() => setDeletingStep(null)}>
                Cancel
              </button>
              <button className="btn primary danger" onClick={() => void removeStep()}>
                Delete
              </button>
            </>
          }
        >
          <p>Delete step “{deletingStep.title || 'Untitled'}”?</p>
        </Dialog>
      )}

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

function SortableStepItem({
  step,
  number,
  tab,
  selected,
  onSelect,
}: {
  step: Step;
  number: number | string;
  tab?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: step.id,
  });
  return (
    <div
      ref={setNodeRef}
      className={`step-item${selected ? ' selected' : ''}${isDragging ? ' dragging' : ''}`}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        ...(tab ? { ['--tab' as string]: tab } : {}),
      }}
      onClick={onSelect}
    >
      <span {...attributes} {...listeners} className="grip">
        <GripVertical size={13} strokeWidth={1.5} />
      </span>
      <StepCallout number={number} sub={step.branch_key ?? '-'} selected={selected} />
      <div className="st">
        <div className="st-title">{step.title || 'Untitled'}</div>
        <div className="st-kind">
          {step.kind} <RevisionMark revision={step.revision} />
        </div>
      </div>
    </div>
  );
}

const STEP_TAB_COLORS = ['var(--tab-blue)', 'var(--tab-green)', 'var(--tab-orange)', 'var(--tab-plum)'];
const BRANCH_COLORS = ['var(--tab-green)', 'var(--tab-plum)', 'var(--tab-orange)', 'var(--tab-blue)'];

/** Rail diagram under a decision step: one colored lane per branch (45° fork
 * into the lane, 90° lane, rejoin line back to the main path). */
function BranchRail({
  decision,
  branches,
  steps,
  selectedId,
  onSelect,
  onReorder,
  onAddStep,
}: {
  decision: Step;
  branches: StepBranch[];
  steps: Step[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onReorder: (decisionId: string, branchKey: string, ordered: Step[]) => void;
  onAddStep: (branchKey: string) => void;
}) {
  const sorted = [...branches].sort((a, b) => a.position - b.position);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  if (sorted.length === 0) return null;
  return (
    <div className="branch-rail">
      {sorted.map((b, bi) => {
        const color = BRANCH_COLORS[bi % BRANCH_COLORS.length];
        const bsteps = steps
          .filter((s) => s.parent_step_id === decision.id && s.branch_key === b.branch_key)
          .sort((x, y) => x.position - y.position);
        return (
          <div className="branch-lane" key={b.id} style={{ ['--branch' as string]: color }}>
            <div className="branch-fork" aria-hidden />
            <div className="branch-label">
              <span className="branch-key" style={{ borderColor: color, color }}>
                {b.branch_key}
              </span>
              <span className="branch-name">{b.label || `Path ${b.branch_key}`}</span>
            </div>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={(e) => {
                if (e.active.id === e.over?.id || !e.over) return;
                const oi = bsteps.findIndex((s) => s.id === e.active.id);
                const ni = bsteps.findIndex((s) => s.id === e.over!.id);
                onReorder(decision.id, b.branch_key, arrayMove(bsteps, oi, ni));
              }}
            >
              <SortableContext items={bsteps.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                {bsteps.map((s, i) => (
                  <SortableStepItem
                    key={s.id}
                    step={s}
                    number={`${b.branch_key}${i + 1}`}
                    tab={color}
                    selected={s.id === selectedId}
                    onSelect={() => onSelect(s.id)}
                  />
                ))}
              </SortableContext>
            </DndContext>
            <button className="btn small ghost branch-add" onClick={() => onAddStep(b.branch_key)}>
              <Plus size={12} strokeWidth={1.5} /> Add to path {b.branch_key}
            </button>
            <svg
              className="branch-end-svg"
              width="18"
              height="18"
              viewBox="0 0 18 18"
              aria-label={b.ends_with === 'end' ? `Path ${b.branch_key} ends the guide` : `Path ${b.branch_key} rejoins the main path`}
            >
              {b.ends_with === 'end' ? (
                /* terminal bar under the lane */
                <>
                  <line x1="9" y1="0" x2="9" y2="10" stroke="var(--branch)" strokeWidth="2" />
                  <line x1="4" y1="12" x2="14" y2="12" stroke="var(--branch)" strokeWidth="2" />
                </>
              ) : (
                /* 45° bend back toward the main line on the left */
                <path d="M14 0 L14 8 L2 16" stroke="var(--branch)" strokeWidth="2" fill="none" />
              )}
            </svg>
          </div>
        );
      })}
    </div>
  );
}

function StepEditor({
  step,
  number,
  branches,
  onBranchesChange,
  onPatch,
  onDelete,
  onInsertBelow,
}: {
  step: Step;
  number: number | string;
  branches: StepBranch[];
  onBranchesChange: () => void;
  onPatch: (p: Partial<Step>) => void;
  onDelete: () => void;
  onInsertBelow: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState('');
  const [annotating, setAnnotating] = useState(false);
  const click = step.click_json ? (JSON.parse(step.click_json) as ClickData) : null;
  const zoom = step.zoom_json
    ? (JSON.parse(step.zoom_json) as { x: number; y: number; w: number; h: number; enabled?: boolean })
    : null;
  const annotations = parseAnnotations(step.annotations_json);
  const manualCrop = parseCrop(step.crop_json);

  const upload = async (file: File) => {
    setUploading(true);
    setUploadErr('');
    try {
      const fd = new FormData();
      fd.set('stepId', step.id); // fields must precede the file part to be parsed
      fd.set('file', file);
      const res = await api<{ image: { id: string } }>('/api/images', { method: 'POST', formData: fd });
      onPatch({ image_id: res.image.id });
    } catch (e) {
      setUploadErr((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const removeImage = async () => {
    await api(`/api/steps/${step.id}/image`, { method: 'DELETE' });
    onPatch({ image_id: null });
  };

  // Persist annotations; when blur/redact exist render + upload a flattened
  // PNG so the original cannot leak through reader/share/export paths.
  const saveAnnotations = async (next: Annotation[], crop: CropRect | null) => {
    const patch: Partial<Step> = {
      annotations_json: next.length ? JSON.stringify(next) : null,
      crop_json: crop ? JSON.stringify(crop) : null,
    };
    setAnnotating(false);
    onPatch(patch);
    if (hasPrivacyAnnotation(next)) {
      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = imageUrl(step.image_id!);
        await img.decode();
        const canvas = renderAnnotatedImage(img, next, crop);
        const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/png'));
        const fd = new FormData();
        fd.set('originalImageId', step.image_id!);
        fd.set('file', blob, 'flattened.png');
        await api('/api/images', { method: 'POST', formData: fd });
      } catch (e) {
        setUploadErr(`Could not save flattened variant: ${(e as Error).message}`);
      }
    }
  };

  const addBranch = async () => {
    await api(`/api/steps/${step.id}/branches`, { method: 'POST', body: { label: 'New path' } });
    onBranchesChange();
  };

  return (
    <div className="panel" style={{ padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 10 }}>
        <StepCallout number={number} sub={step.branch_key ?? '-'} selected />
        <input
          className="title-input"
          style={{ fontSize: 16, flex: 1 }}
          placeholder="Step title"
          value={step.title}
          onChange={(e) => onPatch({ title: e.target.value })}
        />
        <RevisionMark revision={step.revision} />
      </div>

      <div className="kind-bar" role="group" aria-label="Step kind">
        {KINDS.map((k) => (
          <button
            key={k.kind}
            type="button"
            className={`btn small${step.kind === k.kind ? ' active' : ''}`}
            onClick={() => onPatch({ kind: k.kind })}
          >
            {k.icon} {k.label}
          </button>
        ))}
      </div>

      <RichText html={step.body_html} onChange={(html) => onPatch({ body_html: html })} />

      <div style={{ marginTop: 14 }}>
        {step.image_id ? (
          <div>
            <StepImage
              imageId={step.image_id}
              zoom={zoom}
              crop={manualCrop}
              annotations={annotations}
              click={click}
              number={number}
              sub={step.branch_key ?? '-'}
              alt={step.title}
            />
            <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
              <button className="btn small" onClick={() => setAnnotating(true)}>
                <PenLine size={13} strokeWidth={1.5} /> Annotate
              </button>
              <button className="btn small" onClick={() => fileRef.current?.click()}>
                Replace image
              </button>
              <button className="btn small danger" onClick={() => void removeImage()}>
                Remove image
              </button>
              {zoom && (
                <label style={{ fontSize: 13, color: 'var(--ink-2)', display: 'flex', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={zoom.enabled !== false}
                    onChange={(e) =>
                      onPatch({
                        zoom_json: JSON.stringify({ ...zoom, enabled: e.target.checked }),
                      })
                    }
                  />
                  Auto-zoom
                </label>
              )}
              {click && click.rx != null && (
                <label style={{ fontSize: 13, color: 'var(--ink-2)', display: 'flex', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={click.highlight !== false}
                    onChange={(e) =>
                      onPatch({
                        click_json: JSON.stringify({ ...click, highlight: e.target.checked }),
                      })
                    }
                  />
                  Highlight click
                </label>
              )}
            </div>
          </div>
        ) : (
          <button className="btn small" disabled={uploading} onClick={() => fileRef.current?.click()}>
            <ImagePlus size={14} strokeWidth={1.5} />
            {uploading ? 'Uploading…' : 'Add screenshot'}
          </button>
        )}
        {uploadErr && <div className="error-box" style={{ padding: 8 }}>{uploadErr}</div>}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
            e.target.value = '';
          }}
        />
      </div>

      {step.kind === 'decision' && (
        <div className="branch-editor" style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <strong style={{ fontSize: 13 }}>Paths</strong>
            <button className="btn small" onClick={() => void addBranch()}>
              <Plus size={12} strokeWidth={1.5} /> Add path
            </button>
          </div>
          {branches.map((b, i) => (
            <div key={b.id} className="branch-row" style={{ ['--branch' as string]: BRANCH_COLORS[i % BRANCH_COLORS.length] }}>
              <span className="branch-key" style={{ borderColor: 'var(--branch)', color: 'var(--branch)' }}>
                {b.branch_key}
              </span>
              <input
                className="input"
                style={{ flex: 1, padding: '4px 8px', fontSize: 13 }}
                defaultValue={b.label}
                key={b.id + b.label}
                placeholder={`Path ${b.branch_key} label (e.g. "If you're an admin")`}
                onBlur={async (e) => {
                  if (e.target.value !== b.label) {
                    await api(`/api/branches/${b.id}`, { method: 'PATCH', body: { label: e.target.value } });
                    onBranchesChange();
                  }
                }}
              />
              <select
                className="input"
                style={{ padding: '4px 6px', fontSize: 12 }}
                value={b.ends_with}
                onChange={async (e) => {
                  await api(`/api/branches/${b.id}`, { method: 'PATCH', body: { endsWith: e.target.value } });
                  onBranchesChange();
                }}
                aria-label={`Path ${b.branch_key} ending`}
              >
                <option value="rejoin">Rejoin main path</option>
                <option value="end">End guide</option>
              </select>
              <button
                className="btn small danger"
                onClick={async () => {
                  await api(`/api/branches/${b.id}`, { method: 'DELETE' });
                  onBranchesChange();
                }}
                aria-label={`Delete path ${b.branch_key}`}
              >
                <Trash2 size={12} strokeWidth={1.5} />
              </button>
            </div>
          ))}
          {branches.length === 0 && (
            <div className="empty" style={{ padding: 10, fontSize: 13 }}>
              No paths yet — add one for each way this decision can go.
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 18 }}>
        <button className="btn small" onClick={onInsertBelow}>
          <Plus size={13} strokeWidth={1.5} /> Insert step below
        </button>
        <span style={{ flex: 1 }} />
        <button className="btn small danger" onClick={onDelete}>
          <Trash2 size={13} strokeWidth={1.5} /> Delete step
        </button>
      </div>

      {annotating && step.image_id && (
        <AnnotationEditor
          imageSrc={imageUrl(step.image_id)}
          initialAnnotations={annotations}
          initialCrop={manualCrop}
          onSave={saveAnnotations}
          onClose={() => setAnnotating(false)}
        />
      )}
    </div>
  );
}
