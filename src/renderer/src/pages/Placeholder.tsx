export function PlaceholderPage({ title, body }: { title: string; body: string }) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <div className="panel empty">{body}</div>
    </div>
  );
}
