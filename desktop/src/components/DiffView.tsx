function lineColor(line: string): string {
  if (/^(?:\+\+\+|---|@@|diff )/.test(line)) return 'text-muted-foreground';
  if (line.startsWith('+')) return 'bg-success/10 text-success';
  if (line.startsWith('-')) return 'bg-destructive/10 text-destructive';
  return 'text-muted-foreground';
}

/** A unified diff, as `onesetup sync --diff` prints it. */
export function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="mono whitespace-pre-wrap break-words text-[11px] leading-relaxed">
      {diff.split('\n').map((line, i) => (
        <div key={i} className={lineColor(line)}>
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}
