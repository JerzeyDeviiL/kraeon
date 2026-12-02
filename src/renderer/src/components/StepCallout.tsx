// Stationery stamp marker: 24px rounded square, number (+ branch letter) inside.
// Filled accent when the step is selected/open, outlined otherwise.
export function StepCallout({
  number,
  sub = '-',
  selected = false,
}: {
  number: number | string;
  sub?: string;
  selected?: boolean;
}) {
  // Branch steps arrive with a composite number ("A1") that already contains
  // the branch letter — don't append sub a second time ("A1A").
  const hasSub =
    !!sub && sub !== '-' && !String(number).toUpperCase().includes(String(sub).toUpperCase());
  const label = hasSub ? `${number}${sub}` : `${number}`;
  return (
    <span
      className={`step-callout${selected ? ' selected' : ''}`}
      aria-label={`Step ${number}${sub !== '-' ? ` branch ${sub}` : ''}`}
    >
      {label}
    </span>
  );
}

// Red-pencil revision delta: steps edited after capture get a triangle + rev.
export function RevisionMark({ revision }: { revision: number }) {
  if (revision <= 1) return null;
  return (
    <span className="rev-mark" title={`Revised (rev ${revision})`}>
      r{revision}
    </span>
  );
}
