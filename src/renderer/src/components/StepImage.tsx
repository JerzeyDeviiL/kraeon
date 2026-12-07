import { useState } from 'react';
import type { ClickData } from '../../../shared/types';
import { markerPos, type ZoomCrop } from '../../../shared/zoom';
import { highlightRect, highlightBadge } from '../../../shared/highlight';
import {
  ANNOTATION_COLORS,
  type Annotation,
  type CropRect,
} from '../../../shared/annotations';
import { imageUrl } from '../api/client';
import { ClickMarker } from './ClickMarker';
import { ClickHighlight } from './ClickHighlight';

const PRIVACY = new Set(['blur', 'redact']); // baked into flattened variant, not overlaid

// Non-destructive rendering: crop/zoom applied via CSS (overflow hidden +
// translated oversized img); click marker + annotations re-projected into the
// displayed region.
export function StepImage({
  imageId,
  zoom,
  crop,
  annotations = [],
  click,
  number,
  sub = '-',
  alt,
}: {
  imageId: string;
  zoom: (ZoomCrop & { enabled?: boolean }) | null;
  /** manual crop (normalized 0..1) — overrides auto-zoom when present */
  crop?: CropRect | null;
  annotations?: Annotation[];
  click: ClickData | null;
  number: number | string;
  sub?: string;
  alt: string;
}) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  // flattened variant carries baked blur/redact when one exists
  const src = imageUrl(imageId, 'flattened');
  // manual crop (normalized) takes precedence over auto-zoom (image px)
  const cropPx: ZoomCrop | null =
    crop && dims
      ? { x: crop.x * dims.w, y: crop.y * dims.h, w: crop.w * dims.w, h: crop.h * dims.h }
      : zoom && zoom.enabled !== false && dims
        ? zoom
        : null;
  const zoomed = !!(cropPx && cropPx.w > 0 && cropPx.h > 0);
  // normalized view rect for annotation projection
  const view: CropRect =
    crop ??
    (cropPx && dims
      ? { x: cropPx.x / dims.w, y: cropPx.y / dims.h, w: cropPx.w / dims.w, h: cropPx.h / dims.h }
      : { x: 0, y: 0, w: 1, h: 1 });
  const shown = annotations.filter((a) => !PRIVACY.has(a.type));
  // target-rect clicks get the red outline + badge instead of the point marker
  const hl = click && dims ? highlightRect(click, dims.w, dims.h, cropPx) : null;
  const hlBadge = hl ? highlightBadge(hl) : null;
  const marker = click && !hl ? (
    <ClickMarker click={click} number={number} sub={sub} pos={zoomed && dims ? markerPos(click, dims.w, dims.h, cropPx) : undefined} />
  ) : null;
  const highlight = hl && hlBadge ? (
    <ClickHighlight
      rect={hl}
      badge={hlBadge}
      number={number}
      sub={sub}
      point={click && dims && !click.cursorInImage ? markerPos(click, dims.w, dims.h, cropPx) : null}
    />
  ) : null;

  return (
    <div className={zoomed ? 'shot shot-zoomed' : 'shot'}>
      {zoomed ? (
        <div
          style={{
            position: 'relative',
            overflow: 'hidden',
            width: '100%',
            aspectRatio: `${cropPx!.w} / ${cropPx!.h}`,
            border: '1px solid var(--hairline)',
            borderRadius: 'var(--radius-panel)',
            marginTop: 10,
          }}
        >
          <img
            src={src}
            alt={alt}
            style={{
              position: 'absolute',
              width: `${(dims!.w / cropPx!.w) * 100}%`,
              height: 'auto',
              left: `${(-cropPx!.x / cropPx!.w) * 100}%`,
              top: `${(-cropPx!.y / cropPx!.h) * 100}%`,
              maxWidth: 'none',
            }}
          />
          <AnnotationOverlay annotations={shown} view={view} />
          {marker}
          {highlight}
        </div>
      ) : (
        <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%' }}>
          <img className="step-img" src={src} alt={alt} />
          <AnnotationOverlay annotations={shown} view={view} />
        </div>
      )}
      {/* invisible probe to learn natural size for zoom math (display:none'd
          images can have their load deferred, so keep it rendered at 0 size) */}
      <img
        src={src}
        alt=""
        aria-hidden
        style={{ position: 'absolute', width: 0, height: 0, opacity: 0, pointerEvents: 'none' }}
        onLoad={(e) =>
          setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
        }
      />
      {!zoomed && marker}
      {!zoomed && highlight}
    </div>
  );
}

/** SVG overlay re-projecting normalized annotations into the displayed rect. */
function AnnotationOverlay({
  annotations,
  view,
}: {
  annotations: Annotation[];
  view: CropRect;
}) {
  if (annotations.length === 0) return null;
  const px = (x: number) => ((x - view.x) / view.w) * 100;
  const py = (y: number) => ((y - view.y) / view.h) * 100;
  const pw = (w: number) => (w / view.w) * 100;
  const ph = (h: number) => (h / view.h) * 100;
  return (
    <svg
      style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
    >
      {annotations.map((a) => {
        const col = ANNOTATION_COLORS[a.color] ?? ANNOTATION_COLORS.red;
        const sw = Math.max(0.2, (a.strokeWidth ?? 0.004) * 100);
        switch (a.type) {
          case 'rect':
            return (
              <rect key={a.id} x={px(a.x!)} y={py(a.y!)} width={pw(a.w!)} height={ph(a.h!)} fill="none" stroke={col} strokeWidth={sw} />
            );
          case 'highlight':
            return <rect key={a.id} x={px(a.x!)} y={py(a.y!)} width={pw(a.w!)} height={ph(a.h!)} fill={col + '44'} />;
          case 'ellipse':
            return (
              <ellipse key={a.id} cx={px(a.x! + a.w! / 2)} cy={py(a.y! + a.h! / 2)} rx={pw(a.w!) / 2} ry={ph(a.h!) / 2} fill="none" stroke={col} strokeWidth={sw} />
            );
          case 'arrow': {
            return (
              <g key={a.id}>
                <line x1={px(a.x!)} y1={py(a.y!)} x2={px(a.x2!)} y2={py(a.y2!)} stroke={col} strokeWidth={sw} markerEnd="url(#annot-arrowhead)" />
                <defs>
                  <marker id="annot-arrowhead" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto" markerUnits="userSpaceOnUse">
                    <path d="M0,0 L6,3 L0,6 Z" fill={col} />
                  </marker>
                </defs>
              </g>
            );
          }
          case 'pen':
            return (
              <polyline
                key={a.id}
                points={(a.points ?? [])
                  .reduce<string[]>((acc, v, i) => {
                    if (i % 2 === 0) acc.push(`${px(v)},${py(a.points![i + 1])}`);
                    return acc;
                  }, [])
                  .join(' ')}
                fill="none"
                stroke={col}
                strokeWidth={sw}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          case 'text':
            return (
              <text key={a.id} x={px(a.x!)} y={py(a.y!)} fill={col} fontSize={Math.max(2, (a.fontSize ?? 0.025) / view.h)} fontWeight={600}>
                {a.text}
              </text>
            );
          case 'callout':
            return (
              <g key={a.id}>
                <circle cx={px(a.x!)} cy={py(a.y!)} r={2.4} fill="#F4F1EA" stroke={ANNOTATION_COLORS.ink} strokeWidth={0.25} />
                <text x={px(a.x!)} y={py(a.y!) - 0.2} textAnchor="middle" fontSize={2.6} fontWeight={700} fill={ANNOTATION_COLORS.ink}>
                  {a.number ?? 1}
                </text>
                <line x1={px(a.x!) - 2.4} y1={py(a.y!) + 0.7} x2={px(a.x!) + 2.4} y2={py(a.y!) + 0.7} stroke={ANNOTATION_COLORS.ink} strokeWidth={0.25} />
                <text x={px(a.x!)} y={py(a.y!) + 1.9} textAnchor="middle" fontSize={1.4} fontWeight={700} fill={ANNOTATION_COLORS.ink}>
                  -
                </text>
              </g>
            );
          default:
            return null;
        }
      })}
    </svg>
  );
}
