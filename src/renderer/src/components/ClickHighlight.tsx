import {
  CURSOR_BOX,
  CURSOR_PATH,
  type HighlightRect,
  type HighlightBadge,
} from '../../../shared/highlight';
import { StepCallout } from './StepCallout';

// Red target outline + step-number badge, drawn from click_json data (never
// baked into the image). `rect`/`badge` are fractions of the displayed area —
// see shared/highlight.ts for the shared projection.
export function ClickHighlight({
  rect,
  badge,
  number,
  sub = '-',
  point,
}: {
  rect: HighlightRect;
  badge: HighlightBadge;
  number: number | string;
  sub?: string;
  /** click point as fractions of the displayed area — draws a mouse pointer there */
  point?: { x: number; y: number } | null;
}) {
  const box = {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.w * 100}%`,
    height: `${rect.h * 100}%`,
  };
  // badge just outside the corner; translate keeps it clear of the outline
  const badgeStyle =
    badge.corner === 'tl'
      ? {
          left: `${badge.x * 100}%`,
          top: `${badge.y * 100}%`,
          transform: 'translate(-100%, -100%)',
        }
      : {
          left: `${badge.x * 100}%`,
          top: `${badge.y * 100}%`,
          transform: 'translate(0, -100%)',
        };
  return (
    <>
      {/* white halo ring just outside the red outline for contrast on
          red/dark UI — same geometry, wider offset outline underneath */}
      <div className="click-halo" style={box} />
      <div className="click-outline" style={box} />
      <span className="shot-callout click-badge" style={badgeStyle}>
        <StepCallout number={number} sub={sub} />
      </span>
      {point && (
        // screen grabs never contain the real cursor; draw one with its tip
        // on the exact click point so readers see where to click
        <svg
          className="click-cursor"
          viewBox={`-1 -1 ${CURSOR_BOX.w + 2} ${CURSOR_BOX.h + 2}`}
          style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
          aria-hidden
        >
          <path d={CURSOR_PATH} />
        </svg>
      )}
    </>
  );
}
