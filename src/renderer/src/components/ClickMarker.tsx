import type { ClickData } from '../../../shared/types';
import { StepCallout } from './StepCallout';

// Click marker: stamp callout + short straight leader ending in a small ring at
// the exact click point. Rendered from click_json data, never baked into the
// image. `pos` overrides the point as fractions of the displayed area (used when
// the image is rendered zoomed/cropped and the click is re-projected).
export function ClickMarker({
  click,
  number,
  sub = '-',
  pos,
}: {
  click: ClickData;
  number: number | string;
  sub?: string;
  pos?: { x: number; y: number };
}) {
  // Percentage position of the click point within the shown image area.
  const px = pos ? pos.x * 100 : (click.x / click.vw) * 100;
  const py = pos ? pos.y * 100 : (click.y / click.vh) * 100;
  // Stamp sits diagonally off the click, toward the side with more room so it
  // doesn't cover the target: left when the click is right-of-centre (and
  // vice versa), above when it's in the lower half (and vice versa).
  const ox = Math.min(Math.max(px > 55 ? px - 13 : px + 4, 3), 88);
  const oy = Math.min(Math.max(py > 55 ? py - 10 : py + 4, 4), 90);
  return (
    <>
      <svg className="leader" width="100%" height="100%" style={{ inset: 0 }}>
        <line x1={`${ox}%`} y1={`${oy}%`} x2={`${px}%`} y2={`${py}%`} />
        <circle cx={`${px}%`} cy={`${py}%`} r="7" />
      </svg>
      <span className="shot-callout" style={{ left: `${ox}%`, top: `${oy}%` }}>
        <StepCallout number={number} sub={sub} />
      </span>
    </>
  );
}
