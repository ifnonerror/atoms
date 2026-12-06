export function ExportWarnings({ warnings }: { warnings?: readonly string[] }) {
  if (!warnings?.length) return null;
  return (
    <div className="export-warnings" role="note" aria-label="导出兼容性说明">
      {warnings.map((warning, index) => (
        <p key={index}>{warning}</p>
      ))}
    </div>
  );
}
