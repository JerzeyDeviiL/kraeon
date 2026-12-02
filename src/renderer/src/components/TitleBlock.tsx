import type { Guide } from '../../../shared/types';

// Ruled title block: Title, Workspace, Author, Created, Revised, Rev #, Steps.
export function TitleBlock({ guide, workspaceName }: { guide: Guide; workspaceName?: string }) {
  const cells: [string, string][] = [
    ['Workspace', workspaceName ?? '—'],
    ['Author', guide.author_name ?? '—'],
    ['Created', fmt(guide.created_at)],
    ['Revised', fmt(guide.updated_at)],
    ['Rev #', String(guide.revision)],
    ['Steps', String(guide.step_count ?? '—')],
    ['Status', guide.status],
  ];
  return (
    <div className="title-block">
      <div className="tb-title">{guide.title}</div>
      <div className="tb-grid">
        {cells.map(([label, value]) => (
          <div className="tb-cell" key={label}>
            <div className="tb-label">{label}</div>
            <div className="tb-value">{value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
