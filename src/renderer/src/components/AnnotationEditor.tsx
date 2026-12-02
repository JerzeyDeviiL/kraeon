import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Stage,
  Layer,
  Image as KonImage,
  Rect,
  Ellipse,
  Arrow,
  Line,
  Text as KonText,
  Group,
  Circle,
  Transformer,
} from 'react-konva';
import type Konva from 'konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import { nanoid } from 'nanoid';
import {
  ArrowRight,
  BoxSelect,
  Circle as CircleIcon,
  Crop,
  Eraser,
  EyeOff,
  Hash,
  Highlighter,
  Loader2,
  MousePointer2,
  PenLine,
  RectangleHorizontal,
  Redo2,
  ScanEye,
  Square,
  Trash2,
  Type,
  Undo2,
  Wand2,
} from 'lucide-react';
import {
  ANNOTATION_COLORS,
  type Annotation,
  type AnnotationColor,
  type AnnotationType,
  type CropRect,
} from '../../../shared/annotations';
import type { PiiBox } from '../../../shared/pii';
import { detectPiiInImage } from '../lib/ocr';

type Tool =
  | 'select'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'highlight'
  | 'text'
  | 'pen'
  | 'callout'
  | 'blur'
  | 'redact'
  | 'crop';

// A draft can be an annotation-in-progress or the crop rect being dragged.
type DraftShape = Annotation | (Omit<Annotation, 'type'> & { type: 'crop' });

const TOOLS: { tool: Tool; label: string; icon: React.ReactNode }[] = [
  { tool: 'select', label: 'Select / move', icon: <MousePointer2 size={14} /> },
  { tool: 'arrow', label: 'Arrow', icon: <ArrowRight size={14} /> },
  { tool: 'rect', label: 'Rectangle', icon: <Square size={14} /> },
  { tool: 'ellipse', label: 'Ellipse', icon: <CircleIcon size={14} /> },
  { tool: 'highlight', label: 'Highlight', icon: <Highlighter size={14} /> },
  { tool: 'text', label: 'Text', icon: <Type size={14} /> },
  { tool: 'pen', label: 'Pen', icon: <PenLine size={14} /> },
  { tool: 'callout', label: 'Callout', icon: <Hash size={14} /> },
  { tool: 'blur', label: 'Blur', icon: <EyeOff size={14} /> },
  { tool: 'redact', label: 'Redact', icon: <RectangleHorizontal size={14} /> },
  { tool: 'crop', label: 'Crop', icon: <Crop size={14} /> },
];

const COLOR_KEYS = Object.keys(ANNOTATION_COLORS) as AnnotationColor[];
const BASE_W = 880;

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new window.Image();
    i.crossOrigin = 'anonymous';
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Could not load image.'));
    i.src = src;
  });
}

export function AnnotationEditor({
  imageSrc,
  initialAnnotations,
  initialCrop,
  onSave,
  onClose,
}: {
  imageSrc: string;
  initialAnnotations: Annotation[];
  initialCrop: CropRect | null;
  onSave: (annotations: Annotation[], crop: CropRect | null) => void;
  onClose: () => void;
}) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [err, setErr] = useState('');
  const [tool, setTool] = useState<Tool>('select');
  const [color, setColor] = useState<AnnotationColor>('red');
  const [strokeW, setStrokeW] = useState(0.004);
  const [textValue, setTextValue] = useState('');
  const [textFsPx, setTextFsPx] = useState(20); // image px
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftShape | null>(null);
  const [pendingCrop, setPendingCrop] = useState<CropRect | null>(initialCrop);
  const [proposals, setProposals] = useState<PiiBox[] | null>(null);
  const [proposedOn, setProposedOn] = useState<Set<number>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [zoom, setZoom] = useState(1);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ w: BASE_W, h: Math.round(window.innerHeight * 0.68) });
  const stageW = Math.max(200, Math.round(fit.w * zoom));
  const stageHMax = fit.h;

  // "Fit" = fill the available container preserving image aspect.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || !img) return;
    const measure = () => {
      const availW = Math.max(240, el.clientWidth - 16);
      const availH = Math.max(240, el.clientHeight - 16);
      const aspect = img.naturalWidth / img.naturalHeight;
      setFit({ w: Math.min(availW, Math.round(availH * aspect)), h: availH });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [img]);
  const calloutN = useRef(1);
  // history
  const [annotations, setAnnotations] = useState<Annotation[]>(initialAnnotations);
  const past = useRef<Annotation[][]>([]);
  const future = useRef<Annotation[][]>([]);
  const trRef = useRef<Konva.Transformer>(null);
  const shapeRefs = useRef(new Map<string, Konva.Node>());

  const commit = useCallback((next: Annotation[]) => {
    past.current.push(annotations);
    future.current = [];
    setAnnotations(next);
  }, [annotations]);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(annotations);
    setAnnotations(prev);
  }, [annotations]);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(annotations);
    setAnnotations(next);
  }, [annotations]);

  useEffect(() => {
    loadImg(imageSrc).then((el) => {
      setImg(el);
      setTextFsPx(Math.max(16, Math.round(el.naturalHeight * 0.025)));
    }).catch((e) => setErr((e as Error).message));
  }, [imageSrc]);

  useEffect(() => {
    const n = trRef.current;
    const node = selectedId ? shapeRefs.current.get(selectedId) : undefined;
    if (n) n.nodes(node ? [node] : []);
  }, [selectedId, annotations]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        redo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        commit(annotations.filter((a) => a.id !== selectedId));
        setSelectedId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, selectedId, annotations, commit]);

  if (err) return <div className="panel error-box">{err}</div>;
  if (!img) return <div className="panel empty">Loading image…</div>;

  const scale = stageW / img.naturalWidth;
  const stageH = Math.min(img.naturalHeight * scale, stageHMax);
  const H = img.naturalHeight * scale;
  const offY = stageH < H ? (stageH - H) / 2 : 0;
  const toNorm = (p: { x: number; y: number }) => ({
    x: p.x / stageW,
    y: (p.y - offY) / (img.naturalHeight * scale),
  });
  const toStage = (x: number, y: number) => ({ x: x * stageW, y: y * img.naturalHeight * scale + offY });

  const getPos = (e: KonvaEventObject<MouseEvent>) => {
    const stage = e.target.getStage()!;
    const p = stage.getPointerPosition()!;
    return toNorm(p);
  };

  const isRectTool = (t: Tool) =>
    ['rect', 'ellipse', 'highlight', 'blur', 'redact', 'crop'].includes(t);

  const onDown = (e: KonvaEventObject<MouseEvent>) => {
    if (tool === 'select') {
      if (e.target === e.target.getStage() || e.target.name() === 'img') setSelectedId(null);
      return;
    }
    const p = getPos(e);
    const id = nanoid();
    if (tool === 'pen') {
      setDraft({ id, type: 'pen', color, strokeWidth: strokeW, points: [p.x, p.y] });
    } else if (tool === 'arrow') {
      setDraft({ id, type: 'arrow', color, strokeWidth: strokeW, x: p.x, y: p.y, x2: p.x, y2: p.y });
    } else if (tool === 'text') {
      if (!textValue.trim()) return;
      commit([
        ...annotations,
        { id, type: 'text', color, x: p.x, y: p.y, text: textValue.trim(), fontSize: Math.max(16, textFsPx) / img.naturalHeight },
      ]);
      setTextValue('');
      setTool('select');
    } else if (tool === 'callout') {
      commit([
        ...annotations,
        { id, type: 'callout', color: 'ink', x: p.x, y: p.y, number: calloutN.current++ },
      ]);
      setTool('select');
    } else if (isRectTool(tool)) {
      setDraft({ id, type: tool as AnnotationType, color, strokeWidth: strokeW, x: p.x, y: p.y, w: 0, h: 0 });
    }
  };

  const onMove = (e: KonvaEventObject<MouseEvent>) => {
    if (!draft) return;
    const p = getPos(e);
    if (draft.type === 'pen') {
      setDraft({ ...draft, points: [...(draft.points ?? []), p.x, p.y] });
    } else if (draft.type === 'arrow') {
      setDraft({ ...draft, x2: p.x, y2: p.y });
    } else {
      setDraft({
        ...draft,
        w: Math.abs(p.x - draft.x!),
        h: Math.abs(p.y - draft.y!),
        x: Math.min(p.x, draft.x!),
        y: Math.min(p.y, draft.y!),
      });
    }
  };

  const onUp = () => {
    if (!draft) return;
    const d = draft;
    setDraft(null);
    if (d.type === 'crop') {
      if ((d.w ?? 0) > 0.02 && (d.h ?? 0) > 0.02) setPendingCrop({ x: d.x!, y: d.y!, w: d.w!, h: d.h! });
      return;
    }
    const tiny = d.type === 'pen' ? (d.points?.length ?? 0) < 6 : (d.w ?? 0) < 0.005 && !d.x2;
    if (tiny) return;
    commit([...annotations, d]);
  };

  const onTransformEnd = (a: DraftShape, node: Konva.Node) => {
    const sx = node.scaleX();
    const sy = node.scaleY();
    node.scale({ x: 1, y: 1 });
    const np = toNorm({ x: node.x(), y: node.y() });
    const patch: Partial<Annotation> = { x: np.x, y: np.y };
    if (a.type === 'arrow') {
      // arrows aren't resized by transform (endpoints only via anchors later); just move
    } else if (a.w !== undefined && a.h !== undefined) {
      patch.w = (a.w * sx);
      patch.h = (a.h * sy);
    }
    commit(annotations.map((x) => (x.id === a.id ? { ...x, ...patch } : x)));
  };

  /** Translate every coordinate of an annotation by a normalized delta. */
  const translate = (a: Annotation, dx: number, dy: number): Annotation => {
    const p: Annotation = { ...a };
    if (p.x !== undefined) p.x += dx;
    if (p.y !== undefined) p.y += dy;
    if (p.x2 !== undefined) p.x2 += dx;
    if (p.y2 !== undefined) p.y2 += dy;
    if (p.points) p.points = p.points.map((v, i) => v + (i % 2 === 0 ? dx : dy));
    return p;
  };

  const renderShape = (a: DraftShape, isDraft = false) => {
    const col = ANNOTATION_COLORS[a.color] ?? ANNOTATION_COLORS.red;
    const lw = Math.max(2, (a.strokeWidth ?? 0.004) * stageW);
    const common = {
      key: a.id,
      ref: (n: Konva.Node | null) => {
        if (n) shapeRefs.current.set(a.id, n);
        else shapeRefs.current.delete(a.id);
      },
      onClick: () => tool === 'select' && setSelectedId(a.id),
      onTap: () => tool === 'select' && setSelectedId(a.id),
      onTransformEnd: (e: KonvaEventObject<Event>) => onTransformEnd(a, e.target as Konva.Node),
    };
    let shape: React.ReactNode;
    switch (a.type) {
      case 'arrow': {
        const p1 = toStage(a.x!, a.y!);
        const p2 = toStage(a.x2!, a.y2!);
        shape = <Arrow {...common} points={[p1.x, p1.y, p2.x, p2.y]} stroke={col} fill={col} strokeWidth={lw} pointerLength={10} pointerWidth={10} />;
        break;
      }
      case 'rect':
        shape = <Rect {...common} {...rectStage(a)} stroke={col} strokeWidth={lw} />;
        break;
      case 'highlight':
        shape = <Rect {...common} {...rectStage(a)} fill={col + '55'} />;
        break;
      case 'blur':
        shape = <Rect {...common} {...rectStage(a)} fill="#ffffffaa" stroke="#1F2328" dash={[4, 3]} strokeWidth={1} />;
        break;
      case 'redact':
        shape = <Rect {...common} {...rectStage(a)} fill={ANNOTATION_COLORS.ink} />;
        break;
      case 'ellipse':
        shape = (
          <Ellipse
            {...common}
            x={(a.x! + a.w! / 2) * stageW}
            y={(a.y! + a.h! / 2) * img.naturalHeight * scale + offY}
            radiusX={(a.w! / 2) * stageW}
            radiusY={(a.h! / 2) * img.naturalHeight * scale}
            stroke={col}
            strokeWidth={lw}
          />
        );
        break;
      case 'pen': {
        const pts = (a.points ?? []).map((v, i) => (i % 2 === 0 ? v * stageW : v * img.naturalHeight * scale + offY));
        shape = <Line {...common} points={pts} stroke={col} strokeWidth={lw} lineCap="round" lineJoin="round" />;
        break;
      }
      case 'text': {
        const p = toStage(a.x!, a.y!);
        shape = <KonText {...common} x={p.x} y={p.y - (a.fontSize ?? 0.025) * img.naturalHeight * scale} text={a.text ?? ''} fontSize={(a.fontSize ?? 0.025) * img.naturalHeight * scale} fill={col} fontStyle="600" />;
        break;
      }
      case 'crop':
        shape = <Rect {...common} {...rectStage(a)} stroke={ANNOTATION_COLORS.cobalt} dash={[6, 4]} strokeWidth={1.5} />;
        break;
      case 'callout': {
        const p = toStage(a.x!, a.y!);
        const r = Math.max(12, 0.018 * stageW);
        shape = (
          <Group {...common} x={p.x} y={p.y}>
            <Circle radius={r} fill="#F4F1EA" stroke={ANNOTATION_COLORS.ink} strokeWidth={1.5} />
            <KonText text={String(a.number ?? 1)} fontSize={r * 0.9} fontStyle="700" fill={ANNOTATION_COLORS.ink} x={-r} y={-r * 0.85} width={r * 2} align="center" />
          </Group>
        );
        break;
      }
      default:
        return null;
    }
    // select tool: wrap in a movable group; drag applies a normalized delta
    return (
      <Group
        key={`g-${a.id}`}
        draggable={tool === 'select' && !isDraft}
        onDragStart={() => setSelectedId(a.id)}
        onDragEnd={(e) => {
          const node = e.target;
          const dx = node.x() / stageW;
          const dy = node.y() / (img.naturalHeight * scale);
          node.position({ x: 0, y: 0 });
          commit(annotations.map((x) => (x.id === a.id ? translate(x, dx, dy) : x)));
        }}
      >
        {shape}
      </Group>
    );
  };

  const rectStage = (a: DraftShape) => ({
    x: a.x! * stageW,
    y: a.y! * img.naturalHeight * scale + offY,
    width: a.w! * stageW,
    height: a.h! * img.naturalHeight * scale,
  });

  const runDetect = async () => {
    setScanning(true);
    try {
      const boxes = await detectPiiInImage(img);
      setProposals(boxes);
      setProposedOn(new Set(boxes.map((_, i) => i)));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const applyProposals = () => {
    if (!proposals) return;
    const add: Annotation[] = proposals
      .filter((_, i) => proposedOn.has(i))
      .map((b) => ({
        id: nanoid(),
        type: 'blur',
        color: 'ink',
        x: b.rect.x,
        y: b.rect.y,
        w: b.rect.w,
        h: b.rect.h,
      }));
    commit([...annotations, ...add]);
    setProposals(null);
  };

  return (
    <div className="annot-overlay" role="dialog" aria-modal="true" aria-label="Annotation editor">
      <div className="annot-editor">
        <div className="annot-toolbar" role="toolbar" aria-label="Annotation tools">
        {TOOLS.map((t) => (
          <button
            key={t.tool}
            className={`btn small${tool === t.tool ? ' active' : ''}`}
            title={t.label}
            aria-label={t.label}
            onClick={() => setTool(t.tool)}
          >
            {t.icon} <span className="tool-label">{t.label}</span>
          </button>
        ))}
        <span style={{ width: 8 }} />
        {COLOR_KEYS.map((c) => (
          <button
            key={c}
            className="swatch"
            aria-label={`Color ${c}`}
            title={c}
            style={{
              background: ANNOTATION_COLORS[c],
              outline: color === c ? '2px solid var(--ink)' : '1px solid var(--hairline)',
            }}
            onClick={() => setColor(c)}
          />
        ))}
        <select
          className="input"
          style={{ width: 'auto', padding: '2px 6px' }}
          value={strokeW}
          onChange={(e) => setStrokeW(Number(e.target.value))}
          aria-label="Stroke width"
        >
          <option value={0.002}>Thin</option>
          <option value={0.004}>Medium</option>
          <option value={0.008}>Thick</option>
        </select>
        <select
          className="input"
          style={{ width: 'auto', padding: '2px 6px' }}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          aria-label="Canvas zoom"
        >
          <option value={1}>Fit</option>
          <option value={1.5}>150%</option>
          <option value={2}>200%</option>
          <option value={3}>300%</option>
        </select>
        {tool === 'text' && (
          <>
            <input
              className="input"
              style={{ width: 160, padding: '2px 8px' }}
              placeholder="Text, then click image"
              value={textValue}
              onChange={(e) => setTextValue(e.target.value)}
              autoFocus
            />
            <select
              className="input"
              style={{ width: 'auto', padding: '2px 6px' }}
              value={textFsPx}
              onChange={(e) => setTextFsPx(Number(e.target.value))}
              aria-label="Text size"
            >
              {[16, 20, 28, 36, 48, 64, 96]
                .concat([textFsPx])
                .filter((v, i, a) => a.indexOf(v) === i)
                .sort((a, b) => a - b)
                .map((v) => (
                  <option key={v} value={v}>{v}px</option>
                ))}
            </select>
          </>
        )}
        <span style={{ flex: 1 }} />
        <button className="btn small" onClick={undo} disabled={!past.current.length} aria-label="Undo">
          <Undo2 size={14} />
        </button>
        <button className="btn small" onClick={redo} disabled={!future.current.length} aria-label="Redo">
          <Redo2 size={14} />
        </button>
        <button
          className="btn small danger"
          disabled={!selectedId}
          onClick={() => {
            if (selectedId) commit(annotations.filter((a) => a.id !== selectedId));
            setSelectedId(null);
          }}
          aria-label="Delete selected"
        >
          <Trash2 size={14} />
        </button>
      </div>

      <div className="annot-canvas" ref={canvasRef}>
        <Stage width={stageW} height={stageH} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp}>
          <Layer>
            <KonImage image={img} x={0} y={offY} width={stageW} height={img.naturalHeight * scale} name="img" listening={tool === 'select'} />
            {annotations.map((a) => renderShape(a))}
            {draft && renderShape(draft, true)}
            {pendingCrop && (
              <Rect
                x={pendingCrop.x * stageW}
                y={pendingCrop.y * img.naturalHeight * scale + offY}
                width={pendingCrop.w * stageW}
                height={pendingCrop.h * img.naturalHeight * scale}
                stroke="#2D5DA6"
                dash={[6, 4]}
                strokeWidth={1.5}
                listening={false}
              />
            )}
            <Transformer ref={trRef} rotateEnabled={false} flipEnabled={false} />
          </Layer>
        </Stage>
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
        <button className="btn small" onClick={() => void runDetect()} disabled={scanning}>
          {scanning ? <Loader2 size={14} className="spin" /> : <Wand2 size={14} />} Detect sensitive data
        </button>
        <button className="btn small" onClick={() => { setPendingCrop(null); }} disabled={!pendingCrop}>
          <Eraser size={14} /> Clear crop
        </button>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" onClick={() => onSave(annotations, pendingCrop)}>
          Save annotations
        </button>
      </div>

      {proposals && (
        <div className="panel" style={{ marginTop: 12, padding: 12 }}>
          <strong>
            <ScanEye size={14} style={{ verticalAlign: -2 }} /> {proposals.length} sensitive region
            {proposals.length === 1 ? '' : 's'} found — select which to blur:
          </strong>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, margin: '8px 0' }}>
            {proposals.map((p, i) => (
              <label key={i} style={{ display: 'flex', gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={proposedOn.has(i)}
                  onChange={(e) => {
                    const next = new Set(proposedOn);
                    if (e.target.checked) next.add(i);
                    else next.delete(i);
                    setProposedOn(next);
                  }}
                />
                <span className="mono">{p.type}</span> “{p.text.length > 40 ? p.text.slice(0, 40) + '…' : p.text}”
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn small" onClick={() => setProposals(null)}>
              Dismiss
            </button>
            <button className="btn small primary" onClick={applyProposals} disabled={proposedOn.size === 0}>
              <BoxSelect size={14} /> Blur selected
            </button>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
