import type { HighlightRect, HighlightBadge } from '../../../shared/highlight';
import { StepCallout } from './StepCallout';

// Red target outline + step-number badge, drawn from click_json data (never
// baked into the image). `rect`/`badge` are fractions of the displayed area —
// see shared/highlight.ts for the shared projection.
export function ClickHighlight({
  rect,
  badge,
  number,
  sub = '-',
}: {
  rect: HighlightRect;
  badge: HighlightBadge;
  number: number | string;
  sub?: string;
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
    </>
  );
}
